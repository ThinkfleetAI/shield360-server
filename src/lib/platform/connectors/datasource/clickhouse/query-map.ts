/**
 * Map between the vendor-agnostic `Shield360Query` and the existing ClickHouse
 * `MetricParams` shape used by Telemetry UI filters / query builders.
 */

import { cleanDuration, isTraceStatus } from "@/lib/platform/traces/explore-filters";
import type { MetricParams, TimeLimit } from "@/lib/platform/common";
import type {
	NormalizedFilter,
	Shield360Query,
	QuerySort,
	Signal,
} from "../types";
import { parseGenerationHealthChips } from "@/lib/platform/generation-health/classify";
import { hasAgentLoopFilter } from "@/lib/platform/agent-loop/classify";
// SHIELD: application logs — the explorer's log filter keys.
import { isLogSource, LOG_FILTER_KEYS, MAX_LOG_SEARCH_LENGTH } from "@/lib/platform/logs/filters";
// SHIELD: shared filter bar — its clauses travel through the query unchanged.
import { parseFilterClauses } from "@/lib/platform/filter-query/model";

/** Build a `TimeLimit` from an Shield360Query time range. */
export function toTimeLimit(query: Shield360Query): TimeLimit {
	return {
		// Legacy SQL builders interpolate these values into
		// parseDateTimeBestEffort(). Date#toString includes a parenthesized local
		// timezone name that ClickHouse cannot parse, so preserve ISO explicitly.
		start: query.timeRange.start.toISOString(),
		end: query.timeRange.end.toISOString(),
		type: "CUSTOM",
	};
}

/**
 * Extract a status-code filter (if present) into the `statusCode` array the
 * builders understand.
 */
function extractStatusCodes(query: Shield360Query): string[] | undefined {
	const codes = (query.filters || [])
		// SHIELD: traces explorer — a status filter in words (ok, error) is the
		// explorer's, read back as selectedConfig.statuses below.
		.filter((f) => f.target === "status" && !isStatusWords(f.value))
		.flatMap((f) => (Array.isArray(f.value) ? f.value : [f.value]))
		.filter((v): v is string => typeof v === "string");
	return codes.length ? codes : undefined;
}

function mapLogFilter(
	filter: NormalizedFilter,
	add: (key: string, value: unknown) => void,
	selectedConfig: Record<string, unknown>
): boolean {
	if (filter.key === "deployment.environment" && filter.scope === "resource") {
		add("environments", filter.value);
		return true;
	}
	// SHIELD: system logs — the source filter, whichever scope it came under.
	if (filter.key === LOG_FILTER_KEYS.source && filter.op === "in") {
		add("logSources", filter.value);
		return true;
	}
	if (filter.scope !== "log") return false;
	switch (filter.key) {
		case LOG_FILTER_KEYS.severity:
			add("severities", filter.value);
			return true;
		case LOG_FILTER_KEYS.traceId:
			add("traceIds", filter.value);
			return true;
		case LOG_FILTER_KEYS.spanId:
			add("spanIds", filter.value);
			return true;
		case LOG_FILTER_KEYS.body: {
			const value = Array.isArray(filter.value) ? filter.value[0] : filter.value;
			if (filter.op === "contains" && value !== undefined && String(value)) {
				selectedConfig.search = String(value).slice(0, MAX_LOG_SEARCH_LENGTH);
			}
			return true;
		}
	}
	return false;
}

/** SHIELD: traces explorer — a status filter of the explorer's words only. */
function isStatusWords(value: unknown): boolean {
	const list = Array.isArray(value) ? value : [value];
	return list.length > 0 && list.every(isTraceStatus);
}

/** Build a `MetricParams` from an Shield360Query. */
export function toMetricParams(
	query: Shield360Query,
	databaseConfigId?: string
): MetricParams {
	const sort = query.sort?.[0];
	const selectedConfig: Record<string, unknown> = {};
	const customFilters: Array<Record<string, unknown>> = [];
	const add = (key: string, value: unknown) => {
		const values = Array.isArray(value) ? value.map(String) : [String(value)];
		selectedConfig[key] = [
			...((selectedConfig[key] as string[] | undefined) || []),
			...values,
		];
	};
	for (const filter of query.filters || []) {
		// SHIELD: traces explorer — status words and duration bounds come back
		// as the keys the builders read (and the rollup planner refuses).
		if (query.signal === "traces" && filter.target === "status" && isStatusWords(filter.value)) {
			add("statuses", filter.value);
			continue;
		}
		if (query.signal === "traces" && filter.target === "duration" && typeof filter.value === "number") {
			const range = { ...((selectedConfig.durationMs as Record<string, number> | undefined) || {}) };
			if (filter.op === "gte" || filter.op === "gt") range.minMs = filter.value;
			if (filter.op === "lte" || filter.op === "lt") range.maxMs = filter.value;
			selectedConfig.durationMs = range;
			continue;
		}
		if (filter.target === "spanName") {
			add(query.signal === "metrics" ? "metricNames" : "spanNames", filter.value);
			continue;
		}
		if (filter.target !== "attribute" || !filter.key) continue;
		if (filter.key === "service.name") {
			add(query.signal === "traces" ? "applicationNames" : "services", filter.value);
			continue;
		}
		if (query.signal === "traces" && filter.key === "gen_ai.request.model") {
			add("models", filter.value);
			continue;
		}
		if (query.signal === "traces" && filter.key === "gen_ai.system") {
			add("providers", filter.value);
			continue;
		}
		if (query.signal === "traces" && filter.key === "gen_ai.operation.name") {
			add("traceTypes", filter.value);
			continue;
		}
		if (query.signal === "traces" && filter.key === "deployment.environment") {
			add("environments", filter.value);
			continue;
		}
		// SHIELD: application logs — the log explorer's own filters come back
		// as the keys the ClickHouse builders read, not as LogAttributes
		// lookups (a `severity` attribute matched nothing, a second
		// environment was dropped, trace links and body search were lost).
		if (query.signal === "logs" && mapLogFilter(filter, add, selectedConfig)) {
			continue;
		}
		const value = Array.isArray(filter.value) ? filter.value[0] : filter.value;
		customFilters.push({
			attributeType:
				filter.scope === "resource"
					? "ResourceAttributes"
					: query.signal === "logs"
						? "LogAttributes"
						: query.signal === "metrics"
							? "Attributes"
							: "SpanAttributes",
			key: filter.key,
			value: value === undefined ? "" : String(value),
		});
	}
	if (customFilters.length) selectedConfig.customFilters = customFilters;
	if (query.generationHealth?.length) {
		selectedConfig.generationHealth = query.generationHealth;
	}
	if (query.agentLoop) {
		selectedConfig.agentLoop = true;
	}
	if (query.filterClauses?.length) selectedConfig.filterClauses = query.filterClauses;
	return {
		timeLimit: toTimeLimit(query),
		limit: query.limit,
		offset: query.offset,
		...(query.cursor ? { cursor: query.cursor } : {}),
		...(query.logCursor ? { logCursor: query.logCursor, logDirection: query.logDirection } : {}),
		...(query.abortSignal ? { signal: query.abortSignal } : {}),
		statusCode: extractStatusCodes(query),
		databaseConfigId,
		...(query.timezone ? { timezone: query.timezone } : {}),
		selectedConfig,
		sorting: sort
			? { type: sort.field, direction: sort.direction }
			: undefined,
	} as MetricParams;
}

function asDate(value: Date | string | undefined, fallback: Date): Date {
	if (value instanceof Date) return value;
	if (typeof value === "string" && value) {
		const d = new Date(value);
		if (!Number.isNaN(d.getTime())) return d;
	}
	return fallback;
}

function stringList(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value.map((v) => String(v)).filter((v) => v.length > 0);
}

function uniqueStrings(values: string[]): string[] {
	return Array.from(new Set(values));
}

/**
 * Shield360 uses `default` as a synthetic stand-in when
 * `deployment.environment` was missing at materialize time. Emitting it as a
 * hard filter empties Tempo/Loki/Prometheus queries (and misses CH rows with
 * an empty attribute). Treat a lone `default` as "no environment filter".
 */
function realEnvironments(cfg: Record<string, unknown>): string[] {
	const environments = stringList(cfg.environments);
	if (environments.length === 1 && environments[0] === "default") {
		return [];
	}
	return environments;
}

function pushEnvironmentFilter(
	filters: NormalizedFilter[],
	cfg: Record<string, unknown>
) {
	const environments = realEnvironments(cfg);
	if (!environments.length) return;
	filters.push({
		target: "attribute",
		scope: "resource",
		key: "deployment.environment",
		op: "in",
		value: environments,
	});
}

type CustomFilterOp = "eq" | "neq" | "contains" | "in";

function normalizeCustomFilterOp(cf: Record<string, unknown>): CustomFilterOp {
	const opRaw = String(cf.operator || cf.op || "eq");
	if (opRaw === "neq" || opRaw === "!=") return "neq";
	if (opRaw === "contains") return "contains";
	if (opRaw === "in") return "in";
	return "eq";
}

function customFilterValue(value: unknown): string | string[] | undefined {
	if (Array.isArray(value)) return value.map(String);
	return value !== undefined ? String(value) : undefined;
}

/** Build the trace-signal filters (models/providers/spanNames/services/custom). */
function tracesFilters(cfg: Record<string, unknown>): NormalizedFilter[] {
	const filters: NormalizedFilter[] = [];

	const models = stringList(cfg.models);
	if (models.length) {
		filters.push({
			target: "attribute",
			scope: "span",
			key: "gen_ai.request.model",
			op: "in",
			value: models,
		});
	}

	const providers = stringList(cfg.providers);
	if (providers.length) {
		// Primary GenAI provider attr; adapters that only support equality may
		// degrade. Multi-namespace OR (db.system / coding_agent.client) stays
		// ClickHouse-native for now.
		filters.push({
			target: "attribute",
			scope: "span",
			key: "gen_ai.system",
			op: "in",
			value: providers,
		});
	}

	const spanNames = stringList(cfg.spanNames);
	if (spanNames.length) {
		filters.push({ target: "spanName", op: "in", value: spanNames });
	}

	// SHIELD: traces explorer — status in words, duration in milliseconds.
	const statuses = stringList(cfg.statuses).filter(isTraceStatus);
	if (statuses.length) filters.push({ target: "status", op: "in", value: statuses });
	const duration = cleanDuration(cfg.durationMs);
	if (duration?.minMs !== undefined) filters.push({ target: "duration", op: "gte", value: duration.minMs });
	if (duration?.maxMs !== undefined) filters.push({ target: "duration", op: "lte", value: duration.maxMs });

	const traceTypes = stringList(cfg.traceTypes);
	if (traceTypes.length) {
		filters.push({
			target: "attribute",
			scope: "span",
			key: "gen_ai.operation.name",
			op: "in",
			value: traceTypes,
		});
	}

	const serviceNames = stringList(cfg.serviceNames);
	if (serviceNames.length) {
		filters.push({
			target: "attribute",
			scope: "resource",
			key: "service.name",
			op: "in",
			value: serviceNames,
		});
	}

	pushEnvironmentFilter(filters, cfg);

	const applicationNames = stringList(cfg.applicationNames);
	if (applicationNames.length) {
		filters.push({
			target: "attribute",
			scope: "resource",
			key: "service.name",
			op: "in",
			value: applicationNames,
		});
	}

	const versionFilter = cfg.versionFilter as
		| { versionHash?: string; firstSeen?: string; lastSeen?: string }
		| undefined;
	if (versionFilter?.versionHash) {
		filters.push({
			target: "attribute",
			key: "shield360.agent.version_hash",
			op: "eq",
			value: String(versionFilter.versionHash),
		});
	}

	const maxCost = typeof cfg.maxCost === "number" ? cfg.maxCost : Number(cfg.maxCost);
	if (Number.isFinite(maxCost)) {
		filters.push({
			target: "attribute",
			scope: "span",
			key: "gen_ai.usage.cost",
			op: "lte",
			value: maxCost,
		});
	}

	const customFilters = Array.isArray(cfg.customFilters)
		? (cfg.customFilters as Array<Record<string, unknown>>)
		: [];
	for (const cf of customFilters) {
		const key = typeof cf.key === "string" ? cf.key : "";
		if (!key) continue;
		const attributeType = String(cf.attributeType || cf.type || "");
		if (attributeType === "Field") {
			if (key === "SpanName") {
				filters.push({ target: "spanName", op: "eq", value: String(cf.value ?? "") });
			}
			continue;
		}
		const scope =
			cf.scope === "resource" ||
			attributeType === "ResourceAttributes"
				? "resource"
				: "span";
		filters.push({
			target: "attribute",
			scope,
			key,
			op: normalizeCustomFilterOp(cf),
			value: customFilterValue(cf.value),
		});
	}

	return filters;
}

/**
 * Build log-signal filters. Prefer agent-scoped `serviceNames` (and
 * `applicationNames`) in addition to the logs UI's `services` key so the
 * agent Monitoring tab stays locked to the selected agent.
 */
function logsFilters(cfg: Record<string, unknown>): NormalizedFilter[] {
	const filters: NormalizedFilter[] = [];

	const services = uniqueStrings([
		...stringList(cfg.serviceNames),
		...stringList(cfg.services),
		...stringList(cfg.applicationNames),
	]);
	if (services.length) {
		filters.push({
			target: "attribute",
			scope: "resource",
			key: "service.name",
			op: "in",
			value: services,
		});
	}

	pushEnvironmentFilter(filters, cfg);

	// SHIELD: system logs — app, container, system, k8s_event, file, syslog, windows_event.
	const logSources = stringList(cfg.logSources).filter(isLogSource);
	if (logSources.length) {
		filters.push({ target: "attribute", scope: "resource", key: LOG_FILTER_KEYS.source, op: "in", value: logSources });
	}

	const severities = stringList(cfg.severities);
	if (severities.length) {
		filters.push({
			target: "attribute",
			scope: "log",
			key: LOG_FILTER_KEYS.severity,
			op: "in",
			value: severities,
		});
	}

	// SHIELD: application logs — a trace's logs, and full-text search on the body.
	const traceIds = stringList(cfg.traceIds);
	if (traceIds.length) {
		filters.push({ target: "attribute", scope: "log", key: LOG_FILTER_KEYS.traceId, op: "in", value: traceIds });
	}
	const spanIds = stringList(cfg.spanIds);
	if (spanIds.length) {
		filters.push({ target: "attribute", scope: "log", key: LOG_FILTER_KEYS.spanId, op: "in", value: spanIds });
	}
	const search = typeof cfg.search === "string" ? cfg.search.trim().slice(0, MAX_LOG_SEARCH_LENGTH) : "";
	if (search) {
		filters.push({ target: "attribute", scope: "log", key: LOG_FILTER_KEYS.body, op: "contains", value: search });
	}

	const customFilters = Array.isArray(cfg.customFilters)
		? (cfg.customFilters as Array<Record<string, unknown>>)
		: [];
	for (const cf of customFilters) {
		const key = typeof cf.key === "string" ? cf.key : "";
		if (!key) continue;
		const attrType = String(cf.attributeType || cf.type || "");
		const scope =
			attrType === "ResourceAttributes" || cf.scope === "resource"
				? "resource"
				: "log";
		filters.push({
			target: "attribute",
			scope,
			key,
			op: normalizeCustomFilterOp(cf),
			value: customFilterValue(cf.value),
		});
	}

	return filters;
}

/**
 * Build metric-signal filters. Honor agent-scoped `serviceNames` the same way
 * traces do, not only the metrics UI's `services` key.
 */
function metricsFilters(cfg: Record<string, unknown>): NormalizedFilter[] {
	const filters: NormalizedFilter[] = [];

	const metricNames = stringList(cfg.metricNames);
	if (metricNames.length) {
		filters.push({ target: "spanName", op: "in", value: metricNames });
	}

	const services = uniqueStrings([
		...stringList(cfg.serviceNames),
		...stringList(cfg.services),
		...stringList(cfg.applicationNames),
	]);
	if (services.length) {
		filters.push({
			target: "attribute",
			scope: "resource",
			key: "service.name",
			op: "in",
			value: services,
		});
	}

	pushEnvironmentFilter(filters, cfg);

	const customFilters = Array.isArray(cfg.customFilters)
		? (cfg.customFilters as Array<Record<string, unknown>>)
		: [];
	for (const cf of customFilters) {
		const key = typeof cf.key === "string" ? cf.key : "";
		if (!key) continue;
		const attrType = String(cf.attributeType || cf.type || "");
		const scope =
			attrType === "ResourceAttributes" || cf.scope === "resource"
				? "resource"
				: "metric";
		filters.push({
			target: "attribute",
			scope,
			key,
			op: normalizeCustomFilterOp(cf),
			value: customFilterValue(cf.value),
		});
	}

	return filters;
}

/**
 * Map Telemetry UI `MetricParams` onto an `Shield360Query` for external adapters.
 * Covers time range, pagination, sort, status, and the signal-specific
 * `selectedConfig` filters. Filters a vendor cannot express are best-effort —
 * adapters push what they can and may return a broader set. `aiSelector` is
 * pushed for traces (the AI intelligence surface); logs/metrics are returned
 * as-is so the observability pages match their ClickHouse behavior.
 */
export function metricParamsToShield360Query(
	params: MetricParams,
	signal: Signal = "traces",
	opts: { maxDataPoints?: number; interval?: string; aiSelector?: boolean } = {}
): Shield360Query {
	const now = new Date();
	const start = asDate(
		params.timeLimit?.start as Date | string,
		new Date(now.getTime() - 60 * 60 * 1000)
	);
	const end = asDate(params.timeLimit?.end as Date | string, now);
	const cfg = (params.selectedConfig || {}) as Record<string, unknown>;
	const filters: NormalizedFilter[] = [];

	if (signal === "traces" && params.statusCode?.length) {
		filters.push({ target: "status", op: "in", value: params.statusCode });
	}

	// Mirror ClickHouse `operationType` (llm vs vectordb) onto gen_ai.operation.name.
	if (signal === "traces" && params.operationType === "vectordb") {
		filters.push({
			target: "attribute",
			scope: "span",
			key: "gen_ai.operation.name",
			op: "eq",
			value: "vectordb",
		});
	} else if (signal === "traces" && params.operationType === "llm") {
		filters.push({
			target: "attribute",
			scope: "span",
			key: "gen_ai.operation.name",
			op: "neq",
			value: "vectordb",
		});
	}

	if (signal === "traces") filters.push(...tracesFilters(cfg));
	else if (signal === "logs") filters.push(...logsFilters(cfg));
	else if (signal === "metrics") filters.push(...metricsFilters(cfg));

	let sort: QuerySort[] | undefined;
	if (params.sorting?.type) {
		sort = [
			{
				field: String(params.sorting.type),
				direction: params.sorting.direction === "asc" ? "asc" : "desc",
			},
		];
	}

	return {
		signal,
		timeRange: { start, end },
		filters: filters.length ? filters : undefined,
		sort,
		limit: params.limit,
		offset: params.offset,
		...(params.cursor ? { cursor: params.cursor } : {}),
		...(params.logCursor ? { logCursor: params.logCursor, logDirection: params.logDirection } : {}),
		...(params.signal ? { abortSignal: params.signal } : {}),
		aiSelector: opts.aiSelector ?? signal === "traces",
		interval: opts.interval,
		maxDataPoints: opts.maxDataPoints,
		generationHealth: parseGenerationHealthChips(cfg.generationHealth),
		agentLoop: hasAgentLoopFilter(cfg.agentLoop),
		...filterClausesOf(cfg),
	};
}

/** SHIELD: shared filter bar — the clauses, only when they parse (routes refused the rest). */
function filterClausesOf(cfg: Record<string, unknown>): { filterClauses?: Shield360Query["filterClauses"] } {
	if (cfg.filterClauses === undefined) return {};
	const parsed = parseFilterClauses(cfg.filterClauses);
	// Fail closed: a clause list that does not parse matches nothing downstream.
	return { filterClauses: parsed.ok ? (parsed.clauses.length ? parsed.clauses : undefined) : (cfg.filterClauses as Shield360Query["filterClauses"]) };
}
