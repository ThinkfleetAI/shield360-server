import { intelligenceDataCollector } from "@/lib/platform/common";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { SHIELD360_EVALUATION_TABLE_NAME } from "@/lib/platform/evaluation/table-details";
import { FEEDBACK_TABLE } from "@/lib/platform/feedback/model";
import {
	RELEASE_LOOKBACK_HOURS,
	appsQuery,
	releaseEvaluationQuery,
	releaseFeedbackQuery,
	releaseMetricsQuery,
	releasesQuery,
	securityEventsQuery,
	type Sql,
	type Window,
} from "./sql";
import { compareMeasures, comparisonWindows, measureFrom, type ComparisonWindows, type MetricDelta, type ReleaseMeasure } from "./compare";
// SHIELD: release tracking from the span rollups.
import { RELEASE_RAW_LIMIT_HOURS, appsRollupQuery, chooseReleaseSegments, releasesRollupQuery, rollupCostMatches, type ReleaseSegment, type ReleaseTables } from "./rollup-sql";
import type { TargetCoverage } from "@/lib/platform/telemetry/trace-rollups/coverage";
import { consoleLog } from "@/utils/log";

// SHIELD: release tracking — reading releases and comparing two of them for
// one environment (the tenant: its own ClickHouse database). Trace reads go
// through the data source's trace read path; the evaluation, feedback, guard
// and injection tables live in the same database. A table that does not exist
// yet (no evaluations, no guard events) reads as nothing rather than failing
// the comparison.

/** How long one release read may run, in seconds. */
export const RELEASE_QUERY_SECONDS = 20;

export type ReleaseApp = { app: string; calls: number; releases: number };
export type ReleaseRow = {
	release: string;
	firstSeen: string;
	lastSeen: string;
	calls: number;
	errors: number;
	revision: string;
	/** SHIELD: cost behind everything — priced model usage while the release was live (the SDK's list-price figure): an estimate. */
	cost: number;
};

export type ReleaseComparison = {
	app: string;
	current: { release: string; firstSeen: string } & ReleaseMeasure;
	previous: ({ release: string; firstSeen: string } & ReleaseMeasure) | null;
	windows: { current: { start: string; end: string }; previous: { start: string; end: string }; hours: number };
	deltas: MetricDelta[];
	/** Cost is the SDK's list-price figure on each span: always an estimate, never billed spend. */
	costBasis: "estimate";
};

/**
 * SHIELD: what the release rollup beside a traces table holds (its own
 * coverage target, release_1h). Null when rollup reads are off or the table
 * is not one the views watch: then the reads are raw, as before.
 * `rollupsInstalled` says whether this database has the span rollups at all
 * (any target live), to tell "not yet built here" from "never here".
 */
export type ReleaseRollup = { tables: ReleaseTables; release: TargetCoverage; rollupsInstalled: boolean };

export type ReleaseReader = {
	traces(tenantId: string, query: Sql): Promise<Record<string, unknown>[]>;
	tenantTable(tenantId: string, query: Sql): Promise<Record<string, unknown>[]>;
	tracesTable(tenantId: string): Promise<string>;
	rollup?(tenantId: string, tracesTable: string): Promise<ReleaseRollup | null>;
};


const MISSING_TABLE = /UNKNOWN_TABLE|doesn't exist|does not exist/i;

export const liveReleaseReader: ReleaseReader = {
	async traces(tenantId, query) {
		const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
		const scope = await traceReadScope(tenantId);
		const { data, err } = await queryScopedTracesSql(query.sql, scope, tenantId, {
			query_params: query.params,
			clickhouse_settings: { max_execution_time: RELEASE_QUERY_SECONDS },
		});
		if (err) throw new Error(typeof err === "string" ? err : "Releases could not be read.");
		return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
	},
	async tenantTable(tenantId, query) {
		const { data, err } = await intelligenceDataCollector(
			{ query: query.sql, query_params: query.params, clickhouse_settings: { max_execution_time: RELEASE_QUERY_SECONDS } },
			"query",
			tenantId
		);
		if (err) {
			if (MISSING_TABLE.test(String(err))) return [];
			throw new Error(typeof err === "string" ? err : "Release metrics could not be read.");
		}
		return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
	},
	async tracesTable(tenantId) {
		const { traceReadScope } = await import("@/lib/platform/traces/clickhouse-read");
		return (await traceReadScope(tenantId)).table;
	},
	async rollup(tenantId, tracesTable) {
		const [{ rollupReadsEnabled }, { rollupTablesFor }, { readCoverage }, { traceReadScope, queryScopedTracesSql }, { RELEASE_ROLLUP_TABLE }, { siblingTableFor }] = await Promise.all([
			import("@/lib/platform/telemetry/trace-rollups/reads"),
			import("@/lib/platform/telemetry/trace-rollups/plan"),
			import("@/lib/platform/telemetry/trace-rollups/coverage"),
			import("@/lib/platform/traces/clickhouse-read"),
			import("@/lib/platform/telemetry/trace-rollups/release-rollup"),
			import("@/lib/platform/telemetry/table-ref"),
		]);
		if (!rollupReadsEnabled() || !rollupCostMatches() || !rollupTablesFor(tracesTable)) return null;
		const scope = await traceReadScope(tenantId);
		const run = (query: string) => queryScopedTracesSql(query, scope, tenantId) as Promise<{ data?: unknown; err?: unknown }>;
		const coverage = await readCoverage(tracesTable, run, tenantId);
		return {
			tables: { traces: tracesTable, release: siblingTableFor(tracesTable, RELEASE_ROLLUP_TABLE) },
			release: coverage.release,
			rollupsInstalled: coverage.hourly.liveFrom !== null || coverage.index.liveFrom !== null || coverage.release.liveFrom !== null,
		};
	},
};

const HOUR = 3_600_000;
const num = (value: unknown) => {
	const n = Number(value);
	return Number.isFinite(n) ? n : 0;
};
const str = (value: unknown) => (value === null || value === undefined ? "" : String(value));
/** A ClickHouse DateTime64 as an ISO time (it is UTC). */
export const isoOf = (value: unknown): string => {
	const text = str(value);
	if (!text) return "";
	const parsed = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text.replace(" ", "T") : `${text.replace(" ", "T")}Z`);
	return Number.isNaN(parsed) ? "" : new Date(parsed).toISOString();
};

function assertTenant(tenantId: string) {
	if (!isValidTenantId(tenantId)) throw new Error("A release read was built without a valid tenant.");
}

/**
 * SHIELD: how a release list is read.
 *   rollup  the hourly rollup for the hours it holds, otel_traces for the rest
 *   raw     otel_traces over `hours` (30 days when there are no rollups to
 *           read, as before; 7 when the release rollup holds none of the
 *           window, its state is unreadable, or a rollup read failed)
 */
export type ReleasePlan = { kind: "rollup"; tables: ReleaseTables; segments: ReleaseSegment[] } | { kind: "raw"; table: string; hours: number };

export async function planReleaseRead(tenantId: string, table: string, now: Date, reader: ReleaseReader): Promise<ReleasePlan> {
	let rollup: ReleaseRollup | null = null;
	try {
		rollup = reader.rollup ? await reader.rollup(tenantId, table) : null;
	} catch (err) {
		consoleLog(`Release rollup state could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return { kind: "raw", table, hours: RELEASE_RAW_LIMIT_HOURS };
	}
	// No rollups on this database at all (a customer's own ClickHouse): 30 days raw, as before.
	if (!rollup || !rollup.rollupsInstalled) return { kind: "raw", table, hours: RELEASE_LOOKBACK_HOURS };
	const chosen = chooseReleaseSegments(now.getTime(), rollup.release);
	if (!chosen) return { kind: "raw", table, hours: RELEASE_RAW_LIMIT_HOURS };
	return { kind: "rollup", tables: rollup.tables, segments: chosen.segments };
}

const rawWindow = (now: Date, hours: number): Window => ({ start: new Date(now.getTime() - hours * HOUR), end: now });

/** Runs the rollup read; on failure, the seven-day raw read instead. */
async function withFallback(
	tenantId: string,
	plan: ReleasePlan,
	now: Date,
	reader: ReleaseReader,
	rollupQuery: (p: Extract<ReleasePlan, { kind: "rollup" }>) => Sql,
	rawQuery: (table: string, window: Window) => Sql
): Promise<{ rows: Record<string, unknown>[]; fromRollup: boolean }> {
	if (plan.kind === "raw") return { rows: await reader.traces(tenantId, rawQuery(plan.table, rawWindow(now, plan.hours))), fromRollup: false };
	try {
		return { rows: await reader.traces(tenantId, rollupQuery(plan)), fromRollup: true };
	} catch (err) {
		consoleLog(`Release rollup read failed, reading ${RELEASE_RAW_LIMIT_HOURS} h of spans: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return { rows: await reader.traces(tenantId, rawQuery(plan.tables.traces, rawWindow(now, RELEASE_RAW_LIMIT_HOURS))), fromRollup: false };
	}
}

export async function listReleaseApps(tenantId: string, now = new Date(), reader: ReleaseReader = liveReleaseReader): Promise<ReleaseApp[]> {
	assertTenant(tenantId);
	const table = await reader.tracesTable(tenantId);
	const plan = await planReleaseRead(tenantId, table, now, reader);
	const { rows } = await withFallback(tenantId, plan, now, reader, (p) => appsRollupQuery(p.tables, p.segments), appsQuery);
	return rows.map((r) => ({ app: str(r.app), calls: num(r.calls), releases: num(r.releases) })).filter((r) => r.app);
}

const isoOfMs = (value: unknown): string => {
	const n = Number(value);
	return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : "";
};

export async function listReleases(tenantId: string, app: string, now = new Date(), reader: ReleaseReader = liveReleaseReader): Promise<ReleaseRow[]> {
	assertTenant(tenantId);
	const table = await reader.tracesTable(tenantId);
	const plan = await planReleaseRead(tenantId, table, now, reader);
	const { rows, fromRollup } = await withFallback(tenantId, plan, now, reader, (p) => releasesRollupQuery(p.tables, app, p.segments), (t, w) => releasesQuery(t, app, w));
	if (!fromRollup) {
		return rows
			.map((r) => ({
				release: str(r.release),
				firstSeen: isoOf(r.first_seen),
				lastSeen: isoOf(r.last_seen),
				calls: num(r.calls),
				errors: num(r.errors),
				revision: str(r.revision),
				cost: num(r.cost),
			}))
			.filter((r) => r.release && r.firstSeen);
	}
	return rows
		.map((r) => ({
			release: str(r.release),
			firstSeen: isoOfMs(r.first_ms),
			lastSeen: isoOfMs(r.last_ms),
			calls: num(r.calls),
			errors: num(r.errors),
			revision: str(r.revision),
			cost: num(r.cost),
		}))
		.filter((r) => r.release && r.firstSeen);
}

/** One release's measure over one window. */
export async function measureRelease(
	tenantId: string,
	app: string,
	release: string,
	window: Window,
	reader: ReleaseReader = liveReleaseReader
): Promise<ReleaseMeasure> {
	assertTenant(tenantId);
	const table = await reader.tracesTable(tenantId);
	const [spans, evaluation, feedback, guard, injection] = await Promise.all([
		reader.traces(tenantId, releaseMetricsQuery(table, app, release, window)),
		reader.tenantTable(tenantId, releaseEvaluationQuery(SHIELD360_EVALUATION_TABLE_NAME, table, app, release, window)),
		reader.tenantTable(tenantId, releaseFeedbackQuery(FEEDBACK_TABLE, tenantId, app, release, window)),
		reader.tenantTable(tenantId, securityEventsQuery(COLLECTOR_TABLES.guardEvents, tenantId, app, window, "guard")),
		reader.tenantTable(tenantId, securityEventsQuery(COLLECTOR_TABLES.injectionEvents, tenantId, app, window, "injection")),
	]);
	return measureFrom({
		spans: spans[0] || null,
		evaluation: evaluation[0] || null,
		feedback: feedback[0] || null,
		guardEvents: guard[0] ? num(guard[0].events) : 0,
		injectionEvents: injection[0] ? num(injection[0].events) : 0,
	});
}

export type CompareOptions = { hours: number; thresholdPercent: number; minCalls: number; baseline?: string };

const windowText = (w: ComparisonWindows) => ({
	current: { start: w.current.start.toISOString(), end: w.current.end.toISOString() },
	previous: { start: w.previous.start.toISOString(), end: w.previous.end.toISOString() },
	hours: w.hours,
});

/**
 * Compares `release` with the release before it (or `baseline`), from the
 * releases list. Null when the release is not in the list.
 */
export async function compareRelease(
	tenantId: string,
	app: string,
	release: string,
	options: CompareOptions,
	now = new Date(),
	reader: ReleaseReader = liveReleaseReader,
	known?: ReleaseRow[]
): Promise<ReleaseComparison | null> {
	const releases = known || (await listReleases(tenantId, app, now, reader));
	const index = releases.findIndex((r) => r.release === release);
	if (index < 0) return null;
	const current = releases[index];
	const previous = options.baseline ? releases.find((r) => r.release === options.baseline && r.release !== release) || null : releases[index + 1] || null;
	const windows = comparisonWindows(new Date(current.firstSeen), now, options.hours);
	// An older baseline that stopped before this release began is read over
	// its own last stretch of the same length.
	if (previous && previous.lastSeen && Date.parse(previous.lastSeen) < windows.previous.end.getTime()) {
		const end = new Date(previous.lastSeen).getTime() + 1;
		const length = windows.previous.end.getTime() - windows.previous.start.getTime();
		windows.previous = { start: new Date(end - length), end: new Date(end) };
	}
	const [currentMeasure, previousMeasure] = await Promise.all([
		measureRelease(tenantId, app, current.release, windows.current, reader),
		previous ? measureRelease(tenantId, app, previous.release, windows.previous, reader) : Promise.resolve(null),
	]);
	return {
		app,
		current: { release: current.release, firstSeen: current.firstSeen, ...currentMeasure },
		previous: previous && previousMeasure ? { release: previous.release, firstSeen: previous.firstSeen, ...previousMeasure } : null,
		windows: windowText(windows),
		deltas: previousMeasure ? compareMeasures(previousMeasure, currentMeasure, options) : [],
		costBasis: "estimate",
	};
}
