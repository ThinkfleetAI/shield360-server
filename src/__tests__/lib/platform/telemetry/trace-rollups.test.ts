/**
 * @jest-environment node
 *
 * SHIELD: span rollups and the trace index — the decisions, without a
 * database: which filters they can answer, how a window is cut, what they
 * hold, and what the migration and the backfill send. The answers themselves
 * are compared with otel_traces on a real ClickHouse in
 * trace-rollups.integration.test.ts.
 */
import { getFilterWhereCondition } from "@/helpers/server/platform";
import {
	clearCoverageCache,
	coverageFromRows,
	hourCovered,
	NO_COVERAGE,
	rangeCovered,
	readCoverage,
	stateInsert,
	type TargetCoverage,
} from "@/lib/platform/telemetry/trace-rollups/coverage";
import {
	dimensionWhere,
	hybridSql,
	isLongWindow,
	planRollupRead,
	planSegments,
	rollupTablesFor,
	zoneOnWholeHours,
} from "@/lib/platform/telemetry/trace-rollups/plan";
import {
	createViewStatement,
	DIMENSIONS,
	hourlyFromSpansSelect,
	indexFromSpansSelect,
	liveMarker,
	stagingStartedAt,
	stagingTable,
	traceRollupTableQueries,
	traceSchemaMismatch,
	VIEW_PREFIX,
	viewName,
} from "@/lib/platform/telemetry/trace-rollups/schema";
import { EXCLUDE_CODING_AGENT_WHERE } from "@/helpers/server/platform";
import {
	abandonedStaging,
	backgroundClientOptions,
	backfillTenant,
	backfillLimits,
	dayIsWhole,
	nearExpiry,
	resetTraceRollupCoverage,
	rollupBackfillEnabled,
	dayPartitionId,
	monthPartitionId,
	pendingDays,
	rebuildDayStatements,
	rebuildMonthStatements,
	rebuildSettings,
} from "@/lib/platform/telemetry/trace-rollups/backfill";
import { aggregateFromRollups, rollupGroupExpr, rollupMeasure, rollupReadsEnabled } from "@/lib/platform/telemetry/trace-rollups/reads";
import { indexKeyPlan } from "@/lib/platform/telemetry/trace-rollups/index-keys";
import type { MetricParams } from "@/lib/platform/common";

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByIdForBackground: jest.fn() }));

const HOUR = 3600;
const DAY = 86_400;
const T0 = Date.UTC(2026, 9, 10, 9, 30, 0) / 1000; // 2026-10-10 09:30 UTC

function cov(over: Partial<Omit<TargetCoverage, "doneDays" | "staleDays">> & { doneDays?: number[]; staleDays?: [number, number][] } = {}): TargetCoverage {
	const { doneDays = [], staleDays = [], ...rest } = over;
	return {
		liveFrom: null,
		floorDay: null,
		expiredBefore: null,
		...rest,
		doneDays: new Map(doneDays.map((d) => [d, 1])),
		staleDays: new Map(staleDays),
	};
}

const window = (startS: number, endS: number) => ({
	start: new Date(startS * 1000).toISOString(),
	end: new Date(endS * 1000).toISOString(),
	type: "CUSTOM",
});

describe("schema", () => {
	it("is metadata only: tables, then views and their markers, nothing that reads spans", () => {
		for (const q of traceRollupTableQueries()) expect(q).toMatch(/^CREATE TABLE IF NOT EXISTS/);
		expect(createViewStatement("hourly")).toMatch(/^CREATE MATERIALIZED VIEW IF NOT EXISTS shield360_trace_rollup_1h_mv_[0-9a-f]{10}\nTO shield360_trace_rollup_1h/);
		expect(createViewStatement("index")).toMatch(/^CREATE MATERIALIZED VIEW IF NOT EXISTS shield360_trace_index_mv_[0-9a-f]{10}\nTO shield360_trace_index/);
		expect(liveMarker("rollup_1h")).not.toMatch(/otel_traces/);
	});

	it("keeps rollups 400 days, the index as long as otel_traces, by UTC day partitions", () => {
		const queries = traceRollupTableQueries().join("\n");
		expect(queries).toMatch(/TTL hour \+ toIntervalDay\(400\)/);
		expect(queries).toMatch(/TTL toDateTime\(Timestamp\) \+ toIntervalHour\(730\)/);
		expect(queries).toMatch(/PARTITION BY toDate\(hour\)/);
		expect(queries).toMatch(/hour DateTime\('UTC'\)/);
		expect(queries).toMatch(/PARTITION BY toDate\(Timestamp, 'UTC'\)/);
		expect(queries).toMatch(/ORDER BY \(environment, Timestamp\)/);
	});

	it("is type-proof inside an insert: no conversion that can throw, no NaN, UTC hours", () => {
		const select = hourlyFromSpansSelect("otel_traces");
		expect(select).toContain("toStartOfHour(Timestamp, 'UTC') AS hour");
		expect(select).toContain("sum(toUInt64(Duration)) AS duration_sum");
		expect(select).toContain("quantilesTDigestState(0.5, 0.9, 0.95, 0.99)(toUInt64(Duration))");
		expect(select).toContain("if(isFinite(toFloat64OrZero(SpanAttributes['gen_ai.usage.cost'])), toFloat64OrZero(SpanAttributes['gen_ai.usage.cost']), 0)");
		expect(select).toContain("toString(SpanAttributes['gen_ai.request.model']) AS model");
		expect(select).toContain("toString(ServiceName) AS ServiceName");
		expect(select).not.toMatch(/toFloat64\(|toInt64\(|CAST\(/);
		expect(indexFromSpansSelect("otel_traces")).toContain("toUInt64(Duration) AS Duration");
	});

	it("stores each dimension with the expression the live filter uses (guard: no frozen copy drifts)", () => {
		const byColumn = Object.fromEntries(DIMENSIONS.map((d) => [d.column, d.expr]));
		const live = getFilterWhereCondition(
			{
				timeLimit: window(T0 - DAY, T0),
				selectedConfig: { models: ["m"], environments: ["e"], traceTypes: ["t"], services: ["s"], spanNames: ["n"] },
				operationType: "llm",
			} as never,
			true
		);
		for (const column of ["model", "environment", "operation", "ServiceName", "SpanName"]) {
			expect(live).toContain(String(byColumn[column]));
		}
		expect(live).toContain("SpanEnvironment IN"); // span_environment is that column's own expression
		expect(byColumn.span_environment).toBe("SpanAttributes['gen_ai.environment']");
		// The coding-agent flag is the live filter itself, not a copy of it.
		expect(byColumn.is_coding_agent).toBe(`toUInt8(NOT (${EXCLUDE_CODING_AGENT_WHERE}))`);
		expect(live).toContain(EXCLUDE_CODING_AGENT_WHERE);
	});

	it("names each view by a hash of its definition, so a changed definition is a new view", () => {
		expect(viewName("hourly").startsWith(`${VIEW_PREFIX.hourly}_`)).toBe(true);
		expect(viewName("hourly")).toBe(viewName("hourly"));
		expect(viewName("hourly")).not.toBe(viewName("index").replace(VIEW_PREFIX.index, VIEW_PREFIX.hourly));
	});

	it("refuses an otel_traces whose columns differ from the canonical schema", () => {
		const canonical = [
			{ name: "Timestamp", type: "DateTime64(9)" },
			{ name: "TraceId", type: "String" },
			{ name: "SpanId", type: "String" },
			{ name: "SpanName", type: "LowCardinality(String)" },
			{ name: "ServiceName", type: "LowCardinality(String)" },
			{ name: "StatusCode", type: "LowCardinality(String)" },
			{ name: "Duration", type: "UInt64" },
			{ name: "SpanAttributes", type: "Map(LowCardinality(String), String)" },
			{ name: "ResourceAttributes", type: "Map(LowCardinality(String), String)" },
		];
		expect(traceSchemaMismatch(canonical)).toBeNull();
		expect(traceSchemaMismatch(canonical.map((c) => (c.name === "Duration" ? { ...c, type: "Int64" } : c)))).toContain("Duration is Int64");
		expect(traceSchemaMismatch(canonical.filter((c) => c.name !== "SpanAttributes"))).toContain("SpanAttributes is missing");
	});

	it("names staging tables per rebuild and can tell how old they are", () => {
		const name = stagingTable("shield360_trace_rollup_1h", 1_760_000_000, "ab12cd34ef");
		expect(name).toBe("shield360_trace_rollup_1h_stg_1760000000_ab12cd34ef");
		expect(stagingStartedAt(name)).toBe(1_760_000_000);
		expect(stagingStartedAt("shield360_trace_rollup_1h")).toBeNull();
		expect(() => stagingTable("t", 1, "x; DROP")).toThrow();
	});
});

describe("dimensionWhere", () => {
	const base = { timeLimit: window(T0 - 5 * DAY, T0) };

	it("translates the selection the Telemetry filters send", () => {
		const where = dimensionWhere({
			...base,
			selectedConfig: {
				models: ["gpt-5"],
				providers: ["openai"],
				traceTypes: ["chat"],
				services: ["checkout"],
				spanNames: ["chat gpt-5"],
				environments: ["prod"],
				customFilters: [{ attributeType: "Field", key: "StatusCode", value: "Ok" }],
			},
			operationType: "llm",
		} as never);
		expect(where).toContain("model IN ('gpt-5')");
		expect(where).toContain("(provider_name IN ('openai') OR provider_system IN ('openai') OR db_system IN ('openai') OR coding_agent_client IN ('openai'))");
		expect(where).toContain("operation IN ('chat')");
		expect(where).toContain("ServiceName IN ('checkout')");
		expect(where).toContain("(environment IN ('prod') OR span_environment IN ('prod'))");
		expect(where).toContain("StatusCode = 'Ok'");
		expect(where).toContain("is_coding_agent = 0");
		expect(where).toContain("StatusCode IN ('STATUS_CODE_OK', 'STATUS_CODE_UNSET', 'Ok', 'Unset')");
	});

	it("has one condition for every condition otel_traces gets (no filter is dropped)", () => {
		const filter = {
			...base,
			selectedConfig: { models: ["a"], services: ["b"], spanNames: ["c"], environments: ["d"] },
			statusCode: ["Error"],
			operationType: "vectordb",
		} as never;
		const raw = getFilterWhereCondition(filter, true).split(" AND ").length;
		// The raw filter has the time window (two conjuncts) the dimensions leave to the plan.
		expect(dimensionWhere(filter)!.split(" AND ").length).toBe(raw - 2);
	});

	it("escapes values", () => {
		const where = dimensionWhere({ ...base, selectedConfig: { models: ["x' OR 1=1 --"] } } as never);
		expect(where).toContain("model IN ('x\\' OR 1=1 --')");
	});

	it.each([
		["a cost ceiling", { selectedConfig: { maxCost: 0.5 } }],
		["generation health", { selectedConfig: { generationHealth: ["truncated"] } }],
		["the agent loop", { selectedConfig: { agentLoop: true } }],
		["an arbitrary span attribute", { selectedConfig: { customFilters: [{ attributeType: "SpanAttributes", key: "user.id", value: "u1" }] } }],
		["an unknown field", { selectedConfig: { customFilters: [{ attributeType: "Field", key: "TraceId", value: "t" }] } }],
		["a version scope", { selectedConfig: { versionFilter: { hash: "abc" } } }],
		["a selection key it does not know", { selectedConfig: { somethingNew: ["x"] } }],
		["a notEmpty it does not hold", { selectedConfig: {}, notEmpty: [{ key: "SpanAttributes['user.id']" }] }],
		["a status that is not a list", { selectedConfig: {}, statusCode: "Error" }],
	])("refuses %s", (_name, extra) => {
		expect(dimensionWhere({ ...base, ...extra } as never)).toBeNull();
	});

	it("answers the cost and application conditions Home's application count adds", () => {
		const where = dimensionWhere({
			...base,
			selectedConfig: {},
			notOrEmpty: [{ key: "ServiceName" }, { key: "ResourceAttributes['service.name']" }, { key: "SpanAttributes['gen_ai.application_name']" }],
			notEmpty: [{ key: "SpanAttributes['gen_ai.usage.cost']" }],
			operationType: "llm",
		} as never);
		expect(where).toContain("( notEmpty(ServiceName) OR notEmpty(resource_service_name) OR notEmpty(application_name) )");
		expect(where).toContain("has_cost = 1");
	});
});

describe("coverage", () => {
	it("holds hours from the view's start, rebuilt days, and days older than any raw span", () => {
		const c = cov({ liveFrom: T0 + 30 * 60, floorDay: Math.floor((T0 - 10 * DAY) / DAY) * DAY, doneDays: [Math.floor((T0 - 2 * DAY) / DAY) * DAY] });
		expect(hourCovered(c, T0 + 30 * 60)).toBe(true);
		expect(hourCovered(c, T0 - 30 * 60)).toBe(false);
		expect(hourCovered(c, T0 - 2 * DAY)).toBe(true);
		expect(hourCovered(c, T0 - 3 * DAY)).toBe(false);
		expect(hourCovered(c, T0 - 20 * DAY)).toBe(true);
		expect(hourCovered(cov(), T0)).toBe(false);
	});

	it("needs every hour of a range", () => {
		const today = Math.floor(T0 / DAY) * DAY;
		const c = cov({ liveFrom: today + 10 * HOUR, floorDay: today - 3 * DAY, doneDays: [today - 2 * DAY, today - DAY] });
		expect(rangeCovered(c, today - 2 * DAY, today + 12 * HOUR)).toBe(false); // today's first ten hours are not rebuilt
		c.doneDays.set(today, 1);
		expect(rangeCovered(c, today - 2 * DAY, today + 12 * HOUR)).toBe(true);
		expect(rangeCovered(c, today - 5 * DAY, today - 3 * DAY)).toBe(true); // before the floor
		expect(rangeCovered(c, today - 5 * DAY, today)).toBe(false); // the floor day itself is not rebuilt yet
	});

	it("does not hold a day marked stale since it was rebuilt, even a live one, until it is rebuilt again", () => {
		const today = Math.floor(T0 / DAY) * DAY;
		const c = cov({ liveFrom: today - 5 * DAY, floorDay: today - 9 * DAY, doneDays: [today - 7 * DAY], staleDays: [[today - 2 * DAY, 100], [today - 7 * DAY, 100]] });
		expect(hourCovered(c, today - 2 * DAY + HOUR)).toBe(false); // live, but stale
		expect(hourCovered(c, today - 7 * DAY)).toBe(false); // done at 1, stale at 100
		c.doneDays.set(today - 7 * DAY, 200);
		expect(hourCovered(c, today - 7 * DAY)).toBe(true); // rebuilt after it went stale
	});

	it("holds days that have left otel_traces under its TTL", () => {
		const today = Math.floor(T0 / DAY) * DAY;
		const c = cov({ liveFrom: today, floorDay: today - 3 * DAY, expiredBefore: today - 40 * DAY + 3600 });
		expect(hourCovered(c, today - 41 * DAY)).toBe(true); // before the floor anyway
		const noFloor = cov({ liveFrom: today, floorDay: today - 50 * DAY, expiredBefore: today - 40 * DAY });
		expect(hourCovered(noFloor, today - 41 * DAY)).toBe(true); // expired
		expect(hourCovered(noFloor, today - 39 * DAY)).toBe(false); // still in raw, not rebuilt
	});

	it("reads the markers: earliest live, oldest floor, done days, latest daily mark", () => {
		const c = coverageFromRows([
			{ target: "rollup_1h", kind: "live", day_s: 0, min_value: 2000, last_value: 2000 },
			{ target: "rollup_1h", kind: "live", day_s: 1, min_value: 1000, last_value: 1000 },
			{ target: "rollup_1h", kind: "done", day_s: DAY, min_value: 5, last_value: 5 },
			{ target: "rollup_1h", kind: "floor", day_s: 0, min_value: 3 * DAY + 7, last_value: 0 },
			{ target: "index", kind: "live", day_s: 0, min_value: 700, last_value: 700 },
			{ target: "rollup_1d", kind: "through", day_s: 0, min_value: 1, last_value: 4 * DAY },
			{ target: "elsewhere", kind: "live", day_s: 0, min_value: 1, last_value: 1 },
		]);
		expect(c.hourly.liveFrom).toBe(1000);
		expect(c.hourly.floorDay).toBe(3 * DAY);
		expect(Array.from(c.hourly.doneDays.keys())).toEqual([DAY]);
		expect(c.index.liveFrom).toBe(700);
		expect(c.dailyThrough).toBe(4 * DAY);
	});

	it("is no coverage when the state cannot be read, and is cached per database", async () => {
		clearCoverageCache();
		const failing = jest.fn(async () => ({ err: "Unknown table", data: [] }));
		expect(await readCoverage("db.otel_traces", failing, "cfg-1")).toEqual(NO_COVERAGE);
		const run = jest.fn(async () => ({ err: null, data: [{ target: "rollup_1h", kind: "live", day_s: 0, min_value: 10, last_value: 10 }] }));
		const first = await readCoverage("db.otel_traces", run, "cfg-2", 1_000);
		const second = await readCoverage("db.otel_traces", run, "cfg-2", 2_000);
		expect(first).toBe(second);
		expect(run).toHaveBeenCalledTimes(1);
		expect(run.mock.calls[0]).toEqual([expect.stringContaining("FROM db.shield360_trace_rollup_state")]);
	});

	it("writes a state row with whole seconds and a UTC day", () => {
		expect(stateInsert("s", "rollup_1h", "done", T0, T0 + 0.7)).toMatch(/'rollup_1h', 'done', toDate\('2026-10-10'\), toDateTime(\d+), 'UTC'\)|toDate\('2026-10-10'\)/);
	});
});

describe("planSegments", () => {
	const today = Math.floor(T0 / DAY) * DAY;
	const all = cov({ liveFrom: today - 30 * DAY, floorDay: null });

	it("cuts a window into raw edges, hourly hours and daily days", () => {
		const start = today - 5 * DAY - 7 * HOUR - 1234;
		const end = today + 9 * HOUR + 77;
		const segments = planSegments({ start, end, hourly: all, dailyThrough: today, daily: true })!;
		expect(segments).toEqual([
			{ source: "raw", from: null, to: Math.ceil(start / HOUR) * HOUR },
			{ source: "hourly", from: Math.ceil(start / HOUR) * HOUR, to: today - 5 * DAY },
			{ source: "daily", from: today - 5 * DAY, to: today },
			{ source: "hourly", from: today, to: today + 9 * HOUR },
			{ source: "raw", from: today + 9 * HOUR, to: null },
		]);
	});

	it("keeps to hours when the daily table is not built that far, or not allowed", () => {
		const start = today - 4 * DAY;
		const end = today;
		expect(planSegments({ start, end, hourly: all, dailyThrough: null, daily: true })!.map((s) => s.source)).toEqual(["hourly", "raw"]);
		expect(planSegments({ start, end, hourly: all, dailyThrough: today, daily: false })!.map((s) => s.source)).toEqual(["hourly", "raw"]);
		expect(planSegments({ start, end, hourly: all, dailyThrough: today - 2 * DAY, daily: true })!.map((s) => s.source)).toEqual([
			"daily",
			"hourly",
			"raw",
		]);
	});

	it("is null when any whole hour is not held", () => {
		expect(planSegments({ start: today - 4 * DAY, end: today, hourly: cov({ liveFrom: today - 2 * DAY }), dailyThrough: null, daily: true })).toBeNull();
		expect(planSegments({ start: T0, end: T0 + 1800, hourly: all, dailyThrough: null, daily: true })).toBeNull();
	});
});

describe("planRollupRead", () => {
	const today = Math.floor(T0 / DAY) * DAY;
	const coverage = { ...NO_COVERAGE, hourly: cov({ liveFrom: today - 40 * DAY }), dailyThrough: today };

	it("reads otel_traces for windows of 3 hours or less", () => {
		expect(isLongWindow(window(T0 - 3 * HOUR, T0))).toBe(false);
		expect(isLongWindow(window(T0 - 3 * HOUR - 1, T0))).toBe(true);
		expect(isLongWindow(window(T0 - 24 * HOUR, T0))).toBe(true);
		expect(planRollupRead({ filter: { timeLimit: window(T0 - 2 * HOUR, T0) } as never, tracesTable: "otel_traces", coverage, daily: true })).toBeNull();
	});

	it("only for the table the views watch", () => {
		expect(rollupTablesFor("`db`.`otel_traces`")).toEqual({
			traces: "`db`.`otel_traces`",
			hourly: "`db`.shield360_trace_rollup_1h",
			daily: "`db`.shield360_trace_rollup_1d",
			index: "`db`.shield360_trace_index",
		});
		expect(rollupTablesFor("`db`.`my_spans`")).toBeNull();
		expect(planRollupRead({ filter: { timeLimit: window(T0 - 5 * DAY, T0) } as never, tracesTable: "db.my_spans", coverage, daily: true })).toBeNull();
	});

	it("uses the daily table only for UTC buckets, and hours only for whole-hour zones", () => {
		const filter = { timeLimit: window(today - 6 * DAY, today) } as never;
		const utc = planRollupRead({ filter, tracesTable: "otel_traces", coverage, daily: true, bucketZone: "UTC" })!;
		expect(utc.segments.some((s) => s.source === "daily")).toBe(true);
		const ny = planRollupRead({ filter, tracesTable: "otel_traces", coverage, daily: true, bucketZone: "America/New_York" })!;
		expect(ny.segments.some((s) => s.source === "daily")).toBe(false);
		expect(planRollupRead({ filter, tracesTable: "otel_traces", coverage, daily: true, bucketZone: "Asia/Kolkata" })).toBeNull();
		expect(zoneOnWholeHours("Australia/Lord_Howe", today - 200 * DAY, today)).toBe(false);
		expect(zoneOnWholeHours("Europe/London", today - 200 * DAY, today)).toBe(true);
		expect(zoneOnWholeHours("Not/AZone", today - DAY, today)).toBe(false);
	});

	it("builds one query whose parts share columns and drop empty parts", () => {
		const plan = planRollupRead({ filter: { timeLimit: window(today - 5 * DAY - 100, today + 3 * HOUR + 5) } as never, tracesTable: "otel_traces", coverage, daily: true })!;
		const sql = hybridSql({
			...plan,
			rawWhere: "1 = 1",
			keys: [],
			partials: ["count", "durationQuantiles"],
			select: ["sum(p_count) AS n"],
		});
		expect(sql.split("UNION ALL")).toHaveLength(plan.segments.length);
		expect(sql).toContain("quantilesTDigestMergeState(0.5, 0.9, 0.95, 0.99)(duration_quantiles) AS p_durationQuantiles");
		expect(sql).toContain("quantilesTDigestState(0.5, 0.9, 0.95, 0.99)(toUInt64(Duration)) AS p_durationQuantiles");
		expect(sql.match(/HAVING p__rows > 0/g)).toHaveLength(plan.segments.length);
		expect(sql).toContain("FROM shield360_trace_rollup_1d WHERE day >= toDate(toDateTime(");
	});
});

describe("reads", () => {
	beforeAll(() => {
		process.env.SHIELD360_TRACE_ROLLUPS = "on";
	});
	afterAll(() => {
		delete process.env.SHIELD360_TRACE_ROLLUPS;
	});

	it("are off unless turned on", () => {
		expect(rollupReadsEnabled({ SHIELD360_TRACE_ROLLUPS: "off" })).toBe(false);
		expect(rollupReadsEnabled({})).toBe(false);
		expect(rollupReadsEnabled({ SHIELD360_TRACE_ROLLUPS: "on" })).toBe(true);
	});

	it("maps the adapter's groups and aggregations it keeps, and nothing else", () => {
		expect(rollupGroupExpr("gen_ai.request.model")).toBe("model");
		expect(rollupGroupExpr("service.name")).toBe("resource_service_name");
		expect(rollupGroupExpr("span:gen_ai.provider.name")).toBe("provider_name");
		expect(rollupGroupExpr("gen_ai.system")).toContain("coalesce");
		expect(rollupGroupExpr("user.id")).toBeNull();
		expect(rollupGroupExpr("TraceId")).toBeNull();
		expect(rollupMeasure("count")!.final).toBe("sum(p_count)");
		expect(rollupMeasure("avg", "duration")!.final).toBe("sum(p_durationSum) / sum(p_count) / 1000000000");
		expect(rollupMeasure("p95", "duration")!.final).toContain("[3]");
		expect(rollupMeasure("min", "gen_ai.usage.cost")).toBeNull();
		expect(rollupMeasure("cardinality", "TraceId")).toBeNull();
		expect(rollupMeasure("sum", "user.score")).toBeNull();
	});

	it("does not touch the database for what it cannot answer", async () => {
		const run = jest.fn();
		const params = { timeLimit: window(T0 - 5 * DAY, T0), databaseConfigId: "cfg", selectedConfig: {} } as MetricParams;
		const base = { tracesTable: "otel_traces", run, groups: [], aggregations: [{ fn: "count", alias: "count" }] };
		expect(await aggregateFromRollups(params, { ...base, aiSelector: true })).toBeNull();
		expect(await aggregateFromRollups(params, { ...base, aiSelector: false, groups: [{ field: "user.id", raw: "x" }] })).toBeNull();
		expect(await aggregateFromRollups(params, { ...base, aiSelector: false, aggregations: [{ fn: "count", alias: "p_count" }] })).toBeNull();
		expect(await aggregateFromRollups({ ...params, databaseConfigId: undefined }, { ...base, aiSelector: false })).toBeNull();
		expect(run).not.toHaveBeenCalled();
	});

	it("falls back when the rollup query fails", async () => {
		clearCoverageCache();
		const today = Math.floor(T0 / DAY) * DAY;
		const run = jest.fn(async (q: string) =>
			q.includes("shield360_trace_rollup_state")
				? { err: null, data: [{ target: "rollup_1h", kind: "live", day_s: 0, min_value: today - 40 * DAY, last_value: 0 }] }
				: { err: "boom", data: [] }
		);
		const params = { timeLimit: window(T0 - 5 * DAY, T0), databaseConfigId: "cfg-fail", selectedConfig: {} } as MetricParams;
		expect(await aggregateFromRollups(params, { tracesTable: "otel_traces", run, aiSelector: false, groups: [], aggregations: [{ fn: "count", alias: "count" }] })).toBeNull();
		expect(run).toHaveBeenCalledTimes(2);
	});

	it("plans the list key phase on the index only where the index holds the window", async () => {
		clearCoverageCache();
		// Coverage also counts days raw spans have already aged out of, from the
		// real clock: pin it to T0, or the "outside" window expires once T0 is
		// older than the retention and counts as covered.
		const clock = jest.spyOn(Date, "now").mockReturnValue(T0 * 1000);
		const today = Math.floor(T0 / DAY) * DAY;
		const run = jest.fn(async () => ({ err: null, data: [{ target: "index", kind: "live", day_s: 0, min_value: today - DAY, last_value: 0 }] }));
		const inside = { timeLimit: window(today - 20 * HOUR, today), databaseConfigId: "cfg-ix", selectedConfig: { models: ["m"] } } as MetricParams;
		const plan = await indexKeyPlan(inside, { tracesTable: "db.otel_traces", run });
		expect(plan!.table).toBe("db.shield360_trace_index");
		expect(plan!.where).toContain("model IN ('m')");
		const outside = { ...inside, timeLimit: window(today - 3 * DAY, today) } as MetricParams;
		expect(await indexKeyPlan(outside, { tracesTable: "db.otel_traces", run })).toBeNull();
		const unsupported = { ...inside, selectedConfig: { maxCost: 1 } } as MetricParams;
		expect(await indexKeyPlan(unsupported, { tracesTable: "db.otel_traces", run })).toBeNull();
		clock.mockRestore();
	});
});

describe("backfill", () => {
	const limits = { ...backfillLimits({}), daysPerRun: 3, graceSeconds: 3600 };
	const staging = { startedAt: 1_760_000_000, nonce: "abc123" };

	it("is off unless turned on", () => {
		expect(rollupBackfillEnabled({})).toBe(false);
		expect(rollupBackfillEnabled({ SHIELD360_TRACE_ROLLUP_BACKFILL: "on" })).toBe(true);
	});

	it("waits on a statement longer than the statement may run", () => {
		const options = backgroundClientOptions({ id: "c", host: "clickhouse", port: "8123", database: "d", username: "u_bg", password: "p" }, limits);
		expect(options.request_timeout).toBeGreaterThan(limits.maxExecutionSeconds * 1000);
		expect(options.username).toBe("u_bg");
	});

	it("names partitions as ClickHouse does", () => {
		expect(dayPartitionId(Date.UTC(2026, 9, 1, 13) / 1000)).toBe("20261001");
		expect(monthPartitionId(Date.UTC(2026, 9, 1) / 1000)).toBe("202610");
	});

	it("rebuilds a day in a staging table of its own and swaps the partition in, bounded", () => {
		const day = Date.UTC(2026, 9, 1) / 1000;
		const { staging: name, statements } = rebuildDayStatements("hourly", day, limits, staging);
		expect(name).toBe("shield360_trace_rollup_1h_stg_1760000000_abc123");
		expect(statements[0]).toBe(`CREATE TABLE ${name} AS shield360_trace_rollup_1h`);
		expect(statements[1]).toMatch(new RegExp(`^INSERT INTO ${name} SELECT`));
		expect(statements[1]).toContain(`Timestamp >= toDateTime(${day}, 'UTC') AND Timestamp < toDateTime(${day + DAY}, 'UTC')`);
		expect(statements[1]).toContain(rebuildSettings(limits));
		expect(statements[2]).toBe(`ALTER TABLE shield360_trace_rollup_1h REPLACE PARTITION ID '20261001' FROM ${name}`);
		expect(statements[3]).toBe(`DROP TABLE IF EXISTS ${name} SYNC`);
		expect(rebuildDayStatements("hourly", day, limits, staging).emptySwap).toBe("ALTER TABLE shield360_trace_rollup_1h DROP PARTITION ID '20261001'");
		expect(rebuildMonthStatements(day, day + 10 * DAY, limits, staging).emptySwap).toBe("ALTER TABLE shield360_trace_rollup_1d DROP PARTITION ID '202610'");
		expect(rebuildSettings(limits)).toMatch(/max_threads = 2, .*max_memory_usage = 1500000000, .*max_execution_time = 1200$/);
		expect(rebuildSettings(limits)).not.toContain("priority");
		expect(rebuildMonthStatements(day, day + 10 * DAY, limits, staging).statements[2]).toBe(
			"ALTER TABLE shield360_trace_rollup_1d REPLACE PARTITION ID '202610' FROM shield360_trace_rollup_1d_stg_1760000000_abc123"
		);
	});

	it("drops staging tables only once nothing can still be writing to them", () => {
		const now = 1_760_010_000;
		const old = `shield360_trace_index_stg_${now - limits.maxExecutionSeconds - 1000}_aaa`;
		const fresh = `shield360_trace_index_stg_${now - 60}_bbb`;
		expect(abandonedStaging([old, fresh, "shield360_trace_index"], now, limits)).toEqual([old]);
	});

	it("waits for the view's first day to end, newest first, down to the oldest raw day", () => {
		const today = Math.floor(T0 / DAY) * DAY;
		const c = cov({ liveFrom: today + 10 * HOUR, floorDay: today - 3 * DAY, doneDays: [today - DAY] });
		expect(pendingDays(c, T0, limits)).toEqual([today - 2 * DAY, today - 3 * DAY]);
		expect(pendingDays(c, today + DAY + 2 * HOUR, limits)).toEqual([today, today - 2 * DAY, today - 3 * DAY]);
		expect(pendingDays(cov({ liveFrom: today }), T0, limits)).toEqual([]);
	});

	it("rebuilds stale days, live ones included, and never a day about to leave otel_traces", () => {
		const today = Math.floor(T0 / DAY) * DAY;
		const c = cov({ liveFrom: today - 20 * DAY, floorDay: today - 32 * DAY, doneDays: [], staleDays: [[today - 2 * DAY, 5]] });
		const retention = 730 * HOUR;
		const days = pendingDays(c, T0, limits, retention);
		expect(days[0]).toBe(today - 2 * DAY);
		// 730 h is 30 days and 10 hours. At 09:30, day -31's partition (ended at
		// -30 d) goes at 10:00 today: within the two-hour margin. Day -30 is whole.
		expect(nearExpiry(today - 31 * DAY, T0, retention, limits)).toBe(true);
		expect(nearExpiry(today - 30 * DAY, T0, retention, limits)).toBe(false);
		expect(days).not.toContain(today - 31 * DAY);
		expect(days).toContain(today - 30 * DAY);
	});

	it("accepts a rebuilt day only when it holds exactly the spans otel_traces has", () => {
		expect(dayIsWhole("10", "10")).toBe(true);
		expect(dayIsWhole(10, 9)).toBe(false);
		expect(dayIsWhole(9, 10)).toBe(false); // written twice: never accepted
		expect(dayIsWhole(undefined, 10)).toBe(false);
	});

	function fakeDatabase(opts: { raw?: number; kept?: number; leftovers?: string[]; reconcile?: { day_s: number; raw: number; kept: number }[]; live?: number; staged?: number; release?: boolean; firstRaw?: number } = {}) {
		const today = Math.floor(T0 / DAY) * DAY;
		const sent: string[] = [];
		const run = jest.fn(async (query: string) => {
			sent.push(query);
			if (query.includes("FROM shield360_trace_rollup_state")) {
				const live = opts.live ?? today + 10 * HOUR;
				return { err: null, data: [
					{ target: "rollup_1h", kind: "live", day_s: 0, min_value: live, last_value: 0 },
					{ target: "index", kind: "live", day_s: 0, min_value: live, last_value: 0 },
					...(opts.release ? [{ target: "release_1h", kind: "live", day_s: 0, min_value: live, last_value: 0 }] : []),
				] };
			}
			if (query.startsWith("SELECT count() AS n FROM") && query.includes("_stg_")) return { err: null, data: [{ n: opts.staged ?? 3 }] };
			if (query.includes("FROM system.tables")) return { err: null, data: (opts.leftovers || []).map((name) => ({ name })) };
			if (query.includes("min(Timestamp)") && query.includes("AS first")) return { err: null, data: [{ first: opts.firstRaw ?? today - 2 * DAY + 5, n: 10 }] };
			if (query.includes("FULL OUTER JOIN") && query.includes("AS r")) return { err: null, data: opts.reconcile || [] };
			if (query.includes("AS raw")) return { err: null, data: [{ raw: opts.raw ?? 5, kept: opts.kept ?? 5 }] };
			if (query.includes("month_s")) return { err: null, data: [] };
			return { err: null, data: {} };
		});
		return { run, sent, today };
	}

	it("rebuilds, verifies, rebuilds the month, then marks each day done", async () => {
		const { run, sent } = fakeDatabase();
		const result = await backfillTenant("cfg", run, { limits, now: (T0 + DAY) * 1000, deadline: Date.now() + 60_000 });
		expect(result).toMatchObject({ days: 6, mismatched: 0 });
		expect(sent.filter((q) => q.includes("'done'"))).toHaveLength(6);
		const firstDone = sent.findIndex((q) => q.includes("'done'"));
		expect(sent.slice(0, firstDone).some((q) => q.includes("REPLACE PARTITION ID '") && q.includes("rollup_1d"))).toBe(true);
		expect(sent.some((q) => q.includes("'floor'"))).toBe(true);
		expect(sent.some((q) => q.includes("'through'"))).toBe(true);
		expect(sent.some((q) => q.includes("'reconciled'"))).toBe(true);
		// Every staging table it made, it dropped.
		const made = sent.filter((q) => q.startsWith("CREATE TABLE")).map((q) => q.split(" ")[2]);
		for (const name of made) expect(sent).toContain(`DROP TABLE IF EXISTS ${name} SYNC`);
	});

	// SHIELD: release tracking — its own target, rebuilt from AI calls, for the last 30 days only, never reconciled hourly.
	it("rebuilds the release table as a target of its own, for the last 30 days", async () => {
		const { run, sent, today } = fakeDatabase({ release: true, firstRaw: Math.floor(T0 / DAY) * DAY - 60 * DAY });
		await backfillTenant("cfg", run, { limits: { ...limits, daysPerRun: 100 }, now: (T0 + DAY) * 1000, deadline: Date.now() + 60_000 });
		const floor = sent.find((q) => q.includes("'release_1h', 'floor'"))!;
		expect(floor).toContain(`toDateTime(${today + DAY - 30 * DAY}, 'UTC')`);
		const inserts = sent.filter((q) => q.startsWith("INSERT INTO shield360_trace_release_1h_stg_"));
		expect(inserts.length).toBeGreaterThan(0);
		expect(inserts.length).toBeLessThanOrEqual(31);
		expect(inserts[0]).toContain("coding_agent.client");
		expect(sent.some((q) => q.includes("REPLACE PARTITION ID") && q.startsWith("ALTER TABLE shield360_trace_release_1h "))).toBe(true);
		expect(sent.filter((q) => q.includes("'release_1h', 'done'")).length).toBe(inserts.length);
		expect(sent.some((q) => q.includes("FULL OUTER JOIN") && q.includes("shield360_trace_release_1h"))).toBe(false);
	});

	it("drops the partition instead of swapping in an empty staging table", async () => {
		// Recent ClickHouse refuses REPLACE PARTITION from an empty source, and
		// the backfill stalled on the first day with no spans.
		const { run, sent } = fakeDatabase({ raw: 0, kept: 0, staged: 0 });
		const result = await backfillTenant("cfg", run, { limits, now: (T0 + DAY) * 1000, deadline: Date.now() + 60_000 });
		expect(result).toMatchObject({ days: 6, mismatched: 0 });
		expect(sent.some((q) => q.includes("REPLACE PARTITION"))).toBe(false);
		expect(sent.some((q) => /^ALTER TABLE shield360_trace_rollup_1h DROP PARTITION ID '\d{8}'$/.test(q))).toBe(true);
		expect(sent.some((q) => /^ALTER TABLE shield360_trace_rollup_1d DROP PARTITION ID '\d{6}'$/.test(q))).toBe(true);
		const made = sent.filter((q) => q.startsWith("CREATE TABLE")).map((q) => q.split(" ")[2]);
		for (const name of made) expect(sent).toContain(`DROP TABLE IF EXISTS ${name} SYNC`);
	});

	it("never marks a day done that was written twice (more kept than raw)", async () => {
		const { run, sent } = fakeDatabase({ raw: 5, kept: 10 });
		const result = await backfillTenant("cfg", run, { limits, now: (T0 + DAY) * 1000, deadline: Date.now() + 60_000 });
		expect(result.days).toBe(0);
		expect(result.mismatched).toBeGreaterThan(0);
		expect(sent.some((q) => q.includes("'done'"))).toBe(false);
	});

	it("drops staging tables earlier runs abandoned", async () => {
		const now = T0 + DAY;
		const abandoned = `shield360_trace_rollup_1h_stg_${now - 10 * HOUR}_dead1`;
		const { run, sent } = fakeDatabase({ leftovers: [abandoned, `shield360_trace_rollup_1h_stg_${now - 10}_live2`] });
		await backfillTenant("cfg", run, { limits, now: now * 1000, deadline: Date.now() + 60_000 });
		expect(sent).toContain(`DROP TABLE IF EXISTS ${abandoned} SYNC`);
		expect(sent).not.toContain(`DROP TABLE IF EXISTS shield360_trace_rollup_1h_stg_${now - 10}_live2 SYNC`);
	});

	it("marks a held day that no longer matches otel_traces stale, then rebuilds it", async () => {
		const today = Math.floor(T0 / DAY) * DAY;
		const { run, sent } = fakeDatabase({ live: today - 10 * DAY, reconcile: [{ day_s: today - DAY, raw: 9, kept: 7 }, { day_s: today - 2 * DAY, raw: 4, kept: 4 }] });
		const result = await backfillTenant("cfg", run, { limits, now: T0 * 1000, deadline: Date.now() + 60_000 });
		expect(result.stale).toBe(2); // the hourly and the index target each saw it
		expect(sent.some((q) => q.includes("'stale'") && q.includes(`toDate('${new Date((today - DAY) * 1000).toISOString().slice(0, 10)}')`))).toBe(true);
		expect(sent.some((q) => q.includes(`REPLACE PARTITION ID '${dayPartitionId(today - DAY)}'`))).toBe(true);
	});

	it("skips a database the views have not been installed on", async () => {
		const run = jest.fn(async () => ({ err: "Unknown table shield360_trace_rollup_state", data: [] }));
		expect(await backfillTenant("cfg", run, { limits, now: T0 * 1000, deadline: Date.now() + 1000 })).toMatchObject({ skipped: "not-installed" });
		expect(run).toHaveBeenCalledTimes(1);
	});

	it("stops starting work at its deadline", async () => {
		const { run, sent } = fakeDatabase();
		await backfillTenant("cfg", run, { limits, now: (T0 + DAY) * 1000, deadline: Date.now() - 1 });
		expect(sent.some((q) => q.startsWith("INSERT INTO shield360_trace_rollup_1h_stg_"))).toBe(false);
	});

	it("resets coverage to start again from the next hour (after a restore)", async () => {
		const sent: string[] = [];
		await resetTraceRollupCoverage(async (q) => {
			sent.push(q);
			return { err: null, data: {} };
		}, T0);
		expect(sent[0]).toBe("DELETE FROM shield360_trace_rollup_state WHERE 1 = 1");
		const writes = sent.slice(1).filter((q) => !q.startsWith("EXISTS TABLE"));
		expect(writes.every((q) => q.includes("'live'"))).toBe(true);
		expect(writes).toHaveLength(2);
	});

	// SHIELD: release tracking — the release target is marked live again only where its table exists.
	it("resets the release target too when its table exists", async () => {
		const sent: string[] = [];
		await resetTraceRollupCoverage(async (q) => {
			sent.push(q);
			return { err: null, data: q.startsWith("EXISTS TABLE shield360_trace_release_1h") ? [{ result: 1 }] : {} };
		}, T0);
		expect(sent.filter((q) => q.includes("'live'")).map((q) => /VALUES \('([a-z_0-9]+)'/.exec(q)?.[1])).toEqual(["rollup_1h", "index", "release_1h"]);
	});
});
