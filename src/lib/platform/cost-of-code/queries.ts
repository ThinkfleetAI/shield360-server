import { loadModelPrices, type ModelPrice } from "@/lib/platform/collector/pricing";
import { scrubRepositoryUrl } from "@/lib/platform/otlp/enrich/build-info";
import { OTEL_TTL_HOURS } from "@/lib/platform/otlp/schema";
import { queryScopedTracesSql, traceReadScope } from "@/lib/platform/traces/clickhouse-read";
import { attributeToLedger, emptyAuthorship } from "./authorship";
import { DETECTOR_THRESHOLDS, detectWaste, totalSavings } from "./detectors";
import { costOfCodeQuerySettings, mapLimited, MAX_CONCURRENT_STATEMENTS, type ReadOptions } from "./limits";
import { codePathsSql, redundantSql, retriesSql, totalsSql, versionsSql, type CostOfCodeParams } from "./sql";
import type { CodePath, CostOfCodeReport, EntryKind, RedundantGroupRow, RetryGroupRow, TraceRef, VersionRow } from "./types";
import { compareVersions } from "./versions";

// Reads for "Cost of code". Five statements over the tenant's own
// otel_traces (code paths, totals, retries, redundant calls, builds), at most
// two at a time with bound parameters and widget limits (limits.ts), plus the
// project's price table. The
// detectors then work in memory on the aggregated rows, and builds and
// calling files are joined to the AI-code ledger (authorship.ts).

const DAY_MS = 86_400_000;
/** Spans are kept for the collector's TTL; a longer window would read as a drop in spend. */
export const MAX_WINDOW_DAYS = Math.floor(OTEL_TTL_HOURS / 24);
export const CODE_PATH_LIMIT = 1000;

export type CostOfCodeWindow = { start: Date; end: Date };

/** Keeps the window inside what the tables still hold. */
export function clampWindow(window: CostOfCodeWindow, now: Date = new Date()): { start: Date; end: Date; clamped: boolean } {
	const end = window.end.getTime() > now.getTime() ? now : window.end;
	const earliest = end.getTime() - MAX_WINDOW_DAYS * DAY_MS;
	if (window.start.getTime() < earliest) return { start: new Date(earliest), end, clamped: true };
	return { start: window.start, end, clamped: false };
}

export function queryParams(window: { start: Date; end: Date }, service: string): CostOfCodeParams {
	const mid = new Date((window.start.getTime() + window.end.getTime()) / 2);
	return { start: window.start.toISOString(), end: window.end.toISOString(), mid: mid.toISOString(), service };
}

const num = (value: unknown): number => {
	const n = Number(value);
	return Number.isFinite(n) ? n : 0;
};
const str = (value: unknown): string => (value === null || value === undefined ? "" : String(value));
const ENTRY_KINDS: EntryKind[] = ["route", "span", "self", "unknown"];

function refs(traceIds: unknown, spanIds: unknown): TraceRef[] {
	const traces = Array.isArray(traceIds) ? traceIds : [];
	const spans = Array.isArray(spanIds) ? spanIds : [];
	return traces.map((traceId, i) => ({ traceId: str(traceId), spanId: str(spans[i]) })).filter((r) => r.traceId && r.spanId);
}

export function toCodePath(row: Record<string, unknown>): CodePath {
	const kind = str(row.entry_kind) as EntryKind;
	const traceId = str(row.example_trace_id);
	const spanId = str(row.example_span_id);
	return {
		service: str(row.service),
		entry: str(row.entry),
		entryKind: ENTRY_KINDS.includes(kind) ? kind : "unknown",
		operation: str(row.operation),
		codeFunction: str(row.code_function),
		codeFile: str(row.code_file),
		model: str(row.model),
		provider: str(row.provider),
		calls: num(row.calls),
		traces: num(row.traces),
		errors: num(row.errors),
		toolCalls: num(row.tool_calls),
		cost: num(row.cost),
		inputTokens: num(row.input_tokens),
		outputTokens: num(row.output_tokens),
		cacheReadTokens: num(row.cache_read_tokens),
		cachedCalls: num(row.cached_calls),
		inputP05: num(row.input_p05),
		inputP50: num(row.input_p50),
		outputP90: num(row.output_p90),
		callsFirst: num(row.calls_first),
		callsSecond: num(row.calls_second),
		inputAvgFirst: num(row.input_avg_first),
		inputAvgSecond: num(row.input_avg_second),
		outputAvgFirst: num(row.output_avg_first),
		outputAvgSecond: num(row.output_avg_second),
		costWithVersion: num(row.cost_with_version),
		versions: num(row.versions),
		repository: scrubRepositoryUrl(str(row.repository)),
		revision: str(row.revision),
		codeLine: num(row.code_line),
		example: traceId && spanId ? { traceId, spanId } : null,
	};
}

const isoFromMs = (value: unknown): string => {
	const ms = num(value);
	return ms > 0 ? new Date(ms).toISOString() : "";
};

export function toVersionRow(row: Record<string, unknown>): VersionRow {
	const traceId = str(row.example_trace_id);
	const spanId = str(row.example_span_id);
	return {
		service: str(row.service),
		version: str(row.version),
		revision: str(row.revision),
		repository: scrubRepositoryUrl(str(row.repository)),
		refName: str(row.ref_name),
		calls: num(row.calls),
		requests: num(row.requests),
		cost: num(row.cost),
		inputTokens: num(row.input_tokens),
		outputTokens: num(row.output_tokens),
		errors: num(row.errors),
		firstSeen: isoFromMs(row.first_seen_ms),
		lastSeen: isoFromMs(row.last_seen_ms),
		example: traceId && spanId ? { traceId, spanId } : null,
	};
}

export function toRetryRow(row: Record<string, unknown>): RetryGroupRow {
	return {
		service: str(row.service),
		operation: str(row.operation),
		model: str(row.model),
		provider: str(row.provider),
		groups: num(row.groups),
		attempts: num(row.attempts),
		failed: num(row.failed),
		failedCost: num(row.failed_cost),
		cost: num(row.cost),
		maxAttempts: num(row.max_attempts),
		examples: refs(row.example_trace_ids, row.example_span_ids),
	};
}

export function toRedundantRow(row: Record<string, unknown>): RedundantGroupRow {
	return {
		service: str(row.service),
		operation: str(row.operation),
		model: str(row.model),
		provider: str(row.provider),
		groups: num(row.groups),
		calls: num(row.calls),
		extraCalls: num(row.extra_calls),
		cost: num(row.cost),
		wastedCost: num(row.wasted_cost),
		contentMatchedGroups: num(row.content_matched_groups),
		examples: refs(row.example_trace_ids, row.example_span_ids),
	};
}

const share = (part: number, whole: number): number | null => (whole > 0 ? Math.min(1, Math.max(0, part / whole)) : null);

async function run(
	sql: string,
	scope: Awaited<ReturnType<typeof traceReadScope>>,
	tenantId: string,
	params: CostOfCodeParams,
	read: ReadOptions
): Promise<Record<string, unknown>[]> {
	const { err, data } = await queryScopedTracesSql(sql, scope, tenantId, {
		query_params: params,
		clickhouse_settings: read.settings,
		...(read.signal ? { abort_signal: read.signal } : {}),
	});
	if (err) throw new Error(typeof err === "string" ? err : String((err as Error)?.message || err));
	return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
}

async function prices(tenantId: string): Promise<ModelPrice[]> {
	try {
		return await loadModelPrices(tenantId);
	} catch {
		// No price table yet: the detectors that need one fall back to recorded cost.
		return [];
	}
}

/**
 * Cost by code path and the waste in it, for one tenant (the caller's
 * project database) over one window, optionally one service.
 */
export type CostOfCodeOptions = {
	service?: string;
	now?: Date;
	/** The current project's connected repositories (`github.com/owner/repo`). */
	repoKeys?: string[];
	/** Whether the caller's role may read AI-code (authorship) data. */
	canReadAiCode?: boolean;
	/** The request's signal: when the caller goes away, the reads stop. */
	signal?: AbortSignal;
};

export async function costOfCode(tenantId: string, requested: CostOfCodeWindow, options: CostOfCodeOptions = {}): Promise<CostOfCodeReport> {
	const window = clampWindow(requested, options.now);
	const days = Math.max((window.end.getTime() - window.start.getTime()) / DAY_MS, 1 / 24);
	const params = queryParams(window, options.service || "");
	const scope = await traceReadScope(tenantId);

	const read: ReadOptions = { settings: costOfCodeQuerySettings(), signal: options.signal };

	const statements = [
		codePathsSql(scope.table, CODE_PATH_LIMIT),
		totalsSql(scope.table),
		retriesSql(scope.table),
		redundantSql(scope.table, DETECTOR_THRESHOLDS.redundant.minInputTokens, DETECTOR_THRESHOLDS.redundant.maxGapSeconds),
		versionsSql(scope.table),
	];
	const [[pathRows, totalRows, retryRows, redundantRows, versionRows], priceTable] = await Promise.all([
		mapLimited(statements, MAX_CONCURRENT_STATEMENTS, (sql) => run(sql, scope, tenantId, params, read), options.signal),
		prices(tenantId),
	]);

	const paths = pathRows.map(toCodePath);
	const totals = totalRows[0] || {};
	const totalCost = num(totals.total_cost);
	const listedCost = paths.reduce((sum, p) => sum + p.cost, 0);
	const entryCost = paths.reduce((sum, p) => sum + (p.entryKind === "route" || p.entryKind === "span" ? p.cost : 0), 0);
	const routeCost = paths.reduce((sum, p) => sum + (p.entryKind === "route" ? p.cost : 0), 0);

	const findings = detectWaste({
		paths,
		retries: retryRows.map(toRetryRow),
		redundant: redundantRows.map(toRedundantRow),
		prices: priceTable,
		windowDays: days,
	});

	const versions = versionRows.map(toVersionRow);
	const comparisons = compareVersions(versions);
	// The ledger is a second data source; when it cannot be read the cost
	// figures still stand, and the page says the join is unavailable.
	const ledger = await attributeToLedger({
		tenantId,
		canReadAiCode: options.canReadAiCode === true,
		projectRepoKeys: options.repoKeys ?? [],
		comparisons,
		paths,
		read,
	}).catch(() => ({ comparisons, authorship: emptyAuthorship("unavailable") }));

	return {
		window: { start: window.start.toISOString(), end: window.end.toISOString(), days: Math.round(days * 100) / 100, clamped: window.clamped },
		currency: "USD",
		totals: {
			cost: totalCost,
			calls: num(totals.total_calls),
			pricedCalls: num(totals.priced_calls),
			services: num(totals.services),
			coverage: {
				entry: share(entryCost, listedCost),
				route: share(routeCost, listedCost),
				code: share(num(totals.cost_with_code), totalCost),
				version: share(num(totals.cost_with_version), totalCost),
				revision: share(num(totals.cost_with_revision), totalCost),
				repository: share(num(totals.cost_with_repository), totalCost),
				file: share(num(totals.cost_with_file), totalCost),
			},
		},
		paths,
		truncated: paths.length >= CODE_PATH_LIMIT,
		findings,
		savings: totalSavings(findings),
		pricesAvailable: priceTable.length > 0,
		versions,
		comparisons: ledger.comparisons,
		authorship: ledger.authorship,
	};
}
