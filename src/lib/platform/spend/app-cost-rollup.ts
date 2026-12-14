import { getProviderKeyPath } from "@/lib/platform/llm/cost";
import { getTraceMappingKeyFullPath } from "@/helpers/server/trace";
import { combine, hybridSql, planSegments, rollupTablesFor, zoneOnWholeHours, type HybridKey, type SegmentContext } from "@/lib/platform/telemetry/trace-rollups/plan";
import type { RollupCoverage } from "@/lib/platform/telemetry/trace-rollups/coverage";

// SHIELD: app cost from the span rollups.
//
// readAppUsage and readAppDaily (app-cost.ts) read every priced span in the
// window from otel_traces, and so the SpanAttributes map — prompts and all —
// of millions of spans: in prod on 2026-11-10 the per-customer read averaged
// 20 s and 28 of 53 runs hit the 30 s limit, which is why Home's Cost card
// failed. Every value they need is a dimension or a measure of the hourly
// rollup, filled by the same expressions as the spans arrive, so a window is
// read as plan.ts cuts it: whole hours from the rollups, the partial hours at
// either edge from otel_traces. The rows are the same rows: same grouping,
// same filters (priced, not a coding agent, the app, the customer), same sums.
//
// Null — read otel_traces as before — whenever the rollups cannot answer
// exactly: a short window, the trace mapping pointing at attributes the
// rollups do not keep, a day's buckets in a zone off whole hours, or hours the
// rollups do not hold completely.

/** Windows up to this long read otel_traces: one or two raw edges cost as much as the rest. */
export const APP_COST_ROLLUP_MIN_HOURS = 3;

/** The app a rollup row belongs to: APP_NAME_SQL over the columns the views fill with its parts. */
export const ROLLUP_APP_SQL = "coalesce(nullIf(ServiceName, ''), nullIf(resource_service_name, ''), nullIf(application_name, ''), '')";

/** The span attributes app cost reads, and the rollup column holding each. */
const ROLLUP_COLUMN_OF: Record<string, string> = {
	"SpanAttributes['gen_ai.request.model']": "model",
	"SpanAttributes['gen_ai.provider.name']": "provider_name",
	"SpanAttributes['gen_ai.system']": "provider_system",
};
/** The attributes the rollup's cost and token measures are made from (schema.ts MEASURES). */
const ROLLUP_COST = "SpanAttributes['gen_ai.usage.cost']";
const ROLLUP_INPUT = "SpanAttributes['gen_ai.usage.input_tokens']";
const ROLLUP_OUTPUT = "SpanAttributes['gen_ai.usage.output_tokens']";

export type AppCostExprs = { provider: string; cost: string; model: string; input: string; output: string };

/** What app cost reads, from the trace mapping. */
export function appCostExprs(): AppCostExprs {
	const { keyPath } = getProviderKeyPath();
	return {
		provider: keyPath,
		cost: `SpanAttributes['${getTraceMappingKeyFullPath("cost")}']`,
		model: `SpanAttributes['${getTraceMappingKeyFullPath("model")}']`,
		input: `SpanAttributes['${getTraceMappingKeyFullPath("promptTokens")}']`,
		output: `SpanAttributes['${getTraceMappingKeyFullPath("completionTokens")}']`,
	};
}

/**
 * The same values over the rollup's columns, or null when the mapping reads
 * an attribute the rollups do not keep (then otel_traces is the only answer).
 */
export function rollupAppCostExprs(e: AppCostExprs = appCostExprs()): { provider: string; model: string } | null {
	if (e.cost !== ROLLUP_COST || e.input !== ROLLUP_INPUT || e.output !== ROLLUP_OUTPUT) return null;
	const model = ROLLUP_COLUMN_OF[e.model];
	if (!model) return null;
	const providerColumns = getProviderKeyPath().paths.map((path) => ROLLUP_COLUMN_OF[path]);
	if (!providerColumns.length || providerColumns.some((column) => !column)) return null;
	// The same nesting getProviderKeyPath builds over the attributes.
	const provider = providerColumns.reduce((expression, column) => `if(notEmpty(${expression}), ${expression}, ${column})`);
	return { provider, model };
}

export type AppCostQuery = {
	/** The traces table app cost reads (otel_traces, as dataCollector resolves it). */
	tracesTable: string;
	start: Date;
	end: Date;
	/** The raw WHERE app-cost.ts uses (window, priced, not a coding agent, app, customer), with its bound parameters. */
	rawWhere: string;
	app?: string;
	customer?: string;
	coverage: RollupCoverage;
};

type Plan = { sql: string } | null;

function planOf(q: AppCostQuery, zone: string | null, keys: HybridKey[], select: string[]): Plan {
	const tables = rollupTablesFor(q.tracesTable);
	if (!tables) return null;
	const start = Math.floor(q.start.getTime() / 1000);
	const end = Math.floor(q.end.getTime() / 1000);
	if (!(end - start > APP_COST_ROLLUP_MIN_HOURS * 3600)) return null;
	const utc = !zone || zone === "UTC" || zone === "Etc/UTC";
	if (zone && !utc && !zoneOnWholeHours(zone, start, end)) return null;
	// The raw read's upper bound is exclusive (Timestamp < end); the edges here are too.
	const segments = planSegments({ start, end, hourly: q.coverage.hourly, dailyThrough: q.coverage.dailyThrough, daily: utc });
	if (!segments) return null;
	const dims = ["has_cost = 1", "is_coding_agent = 0"];
	if (q.app !== undefined) dims.push(`${ROLLUP_APP_SQL} = {app:String}`);
	if (q.customer !== undefined) dims.push("customer = {customer:String}");
	return {
		sql: hybridSql({
			tables,
			segments,
			rawWhere: q.rawWhere,
			dimsWhere: dims.join(" AND "),
			keys,
			partials: ["costSum", "count", "tokensInOut"],
			select,
		}),
	};
}

/** The rollup read standing in for readAppUsage's query, or null. */
export function appUsageRollupSql(q: AppCostQuery & { byCustomer: boolean; raw: { app: string; customer: string } }, e: AppCostExprs = appCostExprs()): Plan {
	const rollup = rollupAppCostExprs(e);
	if (!rollup) return null;
	const at = (raw: string, onRollup: string) => (ctx: SegmentContext) => (ctx.source === "raw" ? raw : onRollup);
	const keys: HybridKey[] = [
		{ name: "app", expr: at(q.raw.app, ROLLUP_APP_SQL) },
		...(q.byCustomer ? [{ name: "customer", expr: at(q.raw.customer, "customer") }] : []),
		{ name: "provider", expr: at(e.provider, rollup.provider) },
		{ name: "model", expr: at(e.model, rollup.model) },
	];
	const select = [
		"k_app AS app",
		...(q.byCustomer ? ["k_customer AS customer"] : []),
		"k_provider AS provider",
		"k_model AS model",
		`${combine("costSum")} AS amount`,
		`${combine("count")} AS calls`,
		`${combine("tokensInOut")} AS tokens`,
	];
	return planOf(q, null, keys, select);
}

/** The rollup read standing in for readAppDaily's query, or null. */
export function appDailyRollupSql(q: AppCostQuery & { byCustomer: boolean; zone: string; raw: { app: string; customer: string } }, e: AppCostExprs = appCostExprs()): Plan {
	if (!rollupAppCostExprs(e)) return null;
	const at = (raw: string, onRollup: string) => (ctx: SegmentContext) => (ctx.source === "raw" ? raw : onRollup);
	const keys: HybridKey[] = [
		{ name: "app", expr: at(q.raw.app, ROLLUP_APP_SQL) },
		...(q.byCustomer ? [{ name: "customer", expr: at(q.raw.customer, "customer") }] : []),
		{ name: "day", expr: (ctx) => `toString(toDate(${ctx.time}, {zone:String}))` },
	];
	const select = ["k_app AS app", ...(q.byCustomer ? ["k_customer AS customer"] : []), "k_day AS day", `${combine("costSum")} AS amount`];
	return planOf(q, q.zone, keys, select);
}
