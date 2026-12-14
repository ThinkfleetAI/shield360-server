// SHIELD: the long-range trace reads, answered from the rollups.
//
// Each function here takes the same parameters as the otel_traces query it
// stands in for and returns the same rows, or null when it cannot — a short
// window, a filter the rollups do not hold, a database the migration or the
// backfill has not reached — and the caller then runs its own query unchanged.
// See plan.ts for how a window is cut and why the numbers match.

import type { MetricParams } from "@/lib/platform/common";
import { getFilterWhereCondition } from "@/helpers/server/platform";
import { consoleLog } from "@/utils/log";
import { readCoverage } from "./coverage";
import {
	combine,
	hybridSql,
	isLongWindow,
	planRollupRead,
	quantileIndex,
	type HybridKey,
	type PartialName,
	type RollupPlan,
	type SegmentContext,
} from "./plan";

type Runner = (query: string) => Promise<{ data?: unknown; err?: unknown }>;

/**
 * Rollup and index reads, off unless SHIELD360_TRACE_ROLLUPS=on. Separate
 * from the views (SHIELD360_TRACE_ROLLUP_VIEWS) and the backfill
 * (SHIELD360_TRACE_ROLLUP_BACKFILL), so each can be turned on — and back
 * off — on its own.
 */
export function rollupReadsEnabled(env: Record<string, string | undefined> = process.env): boolean {
	return (env.SHIELD360_TRACE_ROLLUPS || "").trim().toLowerCase() === "on";
}

async function plan(
	params: MetricParams & Record<string, any>,
	tracesTable: string,
	run: Runner,
	opts: { daily: boolean; bucketZone?: string }
): Promise<RollupPlan | null> {
	if (!rollupReadsEnabled()) return null;
	// Only for a named data source: its traces table is resolved from it, and
	// a config with its own traces table is not the one the views watch.
	if (!params.databaseConfigId) return null;
	// Decided before reading coverage, so a short window costs nothing extra.
	if (!isLongWindow(params.timeLimit)) return null;
	const coverage = await readCoverage(tracesTable, run, params.databaseConfigId);
	return planRollupRead({
		filter: params,
		tracesTable,
		coverage,
		daily: opts.daily,
		bucketZone: opts.bucketZone,
	});
}

async function runPlanned(sql: string, run: Runner, what: string): Promise<Record<string, unknown>[] | null> {
	try {
		const { data, err } = await run(sql);
		if (err || !Array.isArray(data)) {
			// A rollup read that fails is retried the old way, never shown.
			consoleLog(`Trace rollups: ${what} fell back to otel_traces: ${String(err).slice(0, 300)}`);
			return null;
		}
		return data as Record<string, unknown>[];
	} catch (err) {
		consoleLog(`Trace rollups: ${what} fell back to otel_traces: ${String(err).slice(0, 300)}`);
		return null;
	}
}

function bucketLabelKey(bucket: string, zone: string, format: string): HybridKey {
	return {
		name: "label",
		expr: (ctx: SegmentContext) => `formatDateTime(DATE_TRUNC('${bucket}', ${ctx.time}, '${zone}'), '${format}', '${zone}')`,
	};
}

/**
 * The Telemetry summary chart (observability.ts getSignalSummary, traces and
 * exceptions): count, average duration, cost and tokens per bucket.
 */
export async function summaryFromRollups(
	params: MetricParams,
	opts: { tracesTable: string; run: Runner; bucket: string; zone: string; labelFormat: string }
): Promise<Record<string, unknown>[] | null> {
	const planned = await plan(params, opts.tracesTable, opts.run, {
		// The daily table only cuts whole UTC days.
		daily: opts.bucket !== "hour",
		bucketZone: opts.zone,
	});
	if (!planned) return null;
	const partials: PartialName[] = ["count", "durationSum", "costSum", "tokensTotal", "firstSeen"];
	const sql = hybridSql({
		...planned,
		rawWhere: getFilterWhereCondition(params, true),
		keys: [bucketLabelKey(opts.bucket, opts.zone, opts.labelFormat)],
		partials,
		select: [
			"k_label AS label",
			`CAST(${combine("count")} AS INTEGER) AS count`,
			`CAST(${combine("durationSum")} / ${combine("count")} * 1e-9 AS FLOAT) AS avgDuration`,
			`CAST(${combine("costSum")} AS FLOAT) AS cost`,
			`CAST(${combine("tokensTotal")} AS INTEGER) AS tokens`,
		],
		outer: `ORDER BY ${combine("firstSeen")}`,
	});
	return runPlanned(sql, opts.run, "summary");
}

/** A list's total (request/index.ts getRequests, one row per span). */
export async function countFromRollups(
	params: MetricParams,
	opts: { tracesTable: string; run: Runner }
): Promise<number | null> {
	const planned = await plan(params, opts.tracesTable, opts.run, { daily: true });
	if (!planned) return null;
	const sql = hybridSql({
		...planned,
		rawWhere: getFilterWhereCondition(params, true),
		keys: [],
		partials: ["count"],
		select: [`CAST(${combine("count")} AS INTEGER) AS total`],
	});
	const rows = await runPlanned(sql, opts.run, "count");
	if (!rows) return null;
	return Number(rows[0]?.total ?? 0) || 0;
}

// ---------------------------------------------------------------------------
// The ClickHouse adapter's aggregateSpans (totals, grouped tables, Home counts,
// structured dashboard widgets).

const SPAN_GROUP_COLUMNS: Record<string, string> = {
	"gen_ai.request.model": "model",
	"gen_ai.operation.name": "operation",
	"gen_ai.environment": "span_environment",
	"gen_ai.application_name": "application_name",
	"coding_agent.client": "coding_agent_client",
};
const RESOURCE_GROUP_COLUMNS: Record<string, string> = {
	"deployment.environment": "environment",
	"service.name": "resource_service_name",
};
const PROVIDER = "nullIf(coalesce(nullIf(provider_name, ''), nullIf(provider_system, '')), '')";

/** The rollup column for one of the adapter's group-by fields (adapter.ts fieldToExpr). */
export function rollupGroupExpr(field: string): string | null {
	const scoped = field.match(/^(span|resource):(.+)$/);
	if (scoped) {
		const [, scope, key] = scoped;
		if (scope === "resource") return RESOURCE_GROUP_COLUMNS[key] ?? null;
		if (key === "gen_ai.provider.name") return "provider_name";
		if (key === "gen_ai.system") return "provider_system";
		return SPAN_GROUP_COLUMNS[key] ?? null;
	}
	if (field === "service.name") return "resource_service_name";
	if (field === "deployment.environment") return "environment";
	if (field === "gen_ai.provider.name" || field === "gen_ai.system") return PROVIDER;
	if (field === "SpanName" || field === "ServiceName" || field === "StatusCode") return field;
	if (field.includes(".")) return SPAN_GROUP_COLUMNS[field] ?? null;
	return null;
}

type Measure = { partials: PartialName[]; final: string };
const NS = "1000000000";

/** An aggregation over the rollups, or null when they do not keep it. */
export function rollupMeasure(fn: string, field?: string): Measure | null {
	if (fn === "count") return { partials: ["count"], final: combine("count") };
	if (!field) return null;
	const key = field.replace(/^span:/, "");
	if (key === "duration" || key === "Duration") {
		const scale = (expr: string) => (key === "duration" ? `${expr} / ${NS}` : expr);
		if (fn === "sum") return { partials: ["durationSum"], final: scale(combine("durationSum")) };
		if (fn === "avg") return { partials: ["durationSum", "count"], final: scale(`${combine("durationSum")} / ${combine("count")}`) };
		if (fn === "min") return { partials: ["durationMin"], final: scale(combine("durationMin")) };
		if (fn === "max") return { partials: ["durationMax"], final: scale(combine("durationMax")) };
		const level = { p50: 0.5, p90: 0.9, p95: 0.95, p99: 0.99 }[fn];
		const index = level === undefined ? null : quantileIndex(level);
		if (index === null) return null;
		return { partials: ["durationQuantiles"], final: scale(`toFloat64(${combine("durationQuantiles")}[${index}])`) };
	}
	if (key === "gen_ai.usage.cost") {
		if (fn === "sum") return { partials: ["costSum"], final: combine("costSum") };
		if (fn === "avg") return { partials: ["costSum", "count"], final: `${combine("costSum")} / ${combine("count")}` };
		if (fn === "max") return { partials: ["costMax"], final: combine("costMax") };
		return null;
	}
	if (key === "gen_ai.usage.total_tokens") {
		if (fn === "sum") return { partials: ["tokensTotalFloat"], final: combine("tokensTotalFloat") };
		if (fn === "avg") return { partials: ["tokensTotalFloat", "count"], final: `${combine("tokensTotalFloat")} / ${combine("count")}` };
		return null;
	}
	return null;
}

const RESERVED_ALIAS = /^(k|p)_/;

/**
 * aggregateSpans over the rollups. `groups[i].raw` is the adapter's own
 * expression for group i (used on the raw edges); the result has the same
 * `g<i>` and alias columns.
 */
export async function aggregateFromRollups(
	params: MetricParams,
	opts: {
		tracesTable: string;
		run: Runner;
		aiSelector: boolean;
		groups: { field: string; raw: string }[];
		aggregations: { fn: string; field?: string; alias: string }[];
		limit?: number;
	}
): Promise<Record<string, unknown>[] | null> {
	if (opts.aiSelector) return null;
	const keys: HybridKey[] = [];
	for (let i = 0; i < opts.groups.length; i += 1) {
		const group = opts.groups[i];
		const rollup = rollupGroupExpr(group.field);
		if (!rollup) return null;
		keys.push({ name: `g${i}`, expr: (ctx) => (ctx.source === "raw" ? group.raw : rollup) });
	}
	const partials = new Set<PartialName>();
	const select: string[] = keys.map((key) => `k_${key.name} AS ${key.name}`);
	for (const agg of opts.aggregations) {
		if (RESERVED_ALIAS.test(agg.alias)) return null;
		const measure = rollupMeasure(agg.fn, agg.field);
		if (!measure) return null;
		measure.partials.forEach((p) => partials.add(p));
		select.push(`${measure.final} AS ${agg.alias}`);
	}
	const planned = await plan(params, opts.tracesTable, opts.run, { daily: true });
	if (!planned) return null;
	const sql = hybridSql({
		...planned,
		rawWhere: getFilterWhereCondition(params, true),
		keys,
		partials: Array.from(partials),
		select,
		outer: opts.limit ? `LIMIT ${Math.max(1, Math.floor(Number(opts.limit)))}` : "",
	});
	return runPlanned(sql, opts.run, "aggregate");
}

/**
 * Cost by application (llm/cost.ts getCostByApplication; Home's application
 * count): the first non-empty of the service and application names.
 */
export async function costByApplicationFromRollups(
	params: MetricParams & Record<string, any>,
	opts: { tracesTable: string; run: Runner; rawApplication: string }
): Promise<Record<string, unknown>[] | null> {
	const planned = await plan(params, opts.tracesTable, opts.run, { daily: true });
	if (!planned) return null;
	const rollupApplication = "coalesce(nullIf(ServiceName, ''), nullIf(resource_service_name, ''), nullIf(application_name, ''))";
	const sql = hybridSql({
		...planned,
		rawWhere: getFilterWhereCondition(params, true),
		keys: [{ name: "app", expr: (ctx) => (ctx.source === "raw" ? opts.rawApplication : rollupApplication) }],
		partials: ["costSum"],
		select: ["k_app AS applicationName", `${combine("costSum")} AS cost`],
	});
	return runPlanned(sql, opts.run, "cost by application");
}
