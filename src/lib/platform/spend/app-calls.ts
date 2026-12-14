import { dataCollector, OTEL_TRACES_TABLE_NAME } from "@/lib/platform/common";
import { finiteFloat } from "@/lib/platform/telemetry/trace-rollups/schema";
import { appCostExprs } from "./app-cost-rollup";
import { whereOf } from "./app-cost";
import type { AppCall, AppCalls } from "./app-cost-shared";
import { APP_CALLS_LIMIT } from "./app-cost-shared";

// SHIELD: drill-down (F1) — the priced calls behind one app's cost, for
// Finance's app panel: the costliest model calls the app's traces recorded in
// the window (the same rows and the same filter its cost on Costs → Apps is
// summed from, app-cost.ts), each with its trace for the per-trace cost
// panel. Model, tokens and cost only: never a prompt or a response. Every
// value is a bound parameter; the tenant is the data source the query runs on.

type Window = { start: Date; end: Date };

/** The query, built without running it. */
export function appCallsSql(): string {
	const e = appCostExprs();
	return `SELECT TraceId AS trace_id, SpanId AS span_id, toString(Timestamp) AS at, SpanName AS operation, ${e.model} AS model,
		${finiteFloat(e.cost)} AS cost, toInt64OrZero(${e.input}) AS input_tokens, toInt64OrZero(${e.output}) AS output_tokens
		FROM ${OTEL_TRACES_TABLE_NAME} WHERE ${whereOf(e.cost, "app")}
		ORDER BY cost DESC, Timestamp DESC LIMIT ${APP_CALLS_LIMIT + 1}`;
}

const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export async function readAppCalls(tenantId: string, window: Window, app: string): Promise<AppCalls> {
	const { data, err } = await dataCollector({ query: appCallsSql(), query_params: { start: window.start.toISOString(), end: window.end.toISOString(), app } }, "query", tenantId);
	if (err) {
		if (/UNKNOWN_TABLE|doesn't exist/i.test(String(err))) return { app, calls: [], truncated: false };
		throw new Error("App calls could not be read.");
	}
	const rows = (Array.isArray(data) ? data : []) as Record<string, unknown>[];
	const calls: AppCall[] = rows.slice(0, APP_CALLS_LIMIT).map((r) => ({
		traceId: String(r.trace_id ?? ""),
		spanId: String(r.span_id ?? ""),
		at: String(r.at ?? ""),
		operation: String(r.operation ?? ""),
		model: String(r.model ?? ""),
		cost: n(r.cost),
		inputTokens: n(r.input_tokens),
		outputTokens: n(r.output_tokens),
	}));
	return { app, calls, truncated: rows.length > APP_CALLS_LIMIT };
}
