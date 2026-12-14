import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { mergeEbpfMap } from "@/lib/apm/ebpf-map";
import { consoleLog } from "@/utils/log";
import { computeAgentKey } from "@/lib/platform/agents/agent-key";
import {
	HISTOGRAM_STEPS_PER_DECADE,
	buildDependenciesQuery,
	buildDependencyEdgesQuery,
	buildDeploysQuery,
	buildErrorsQuery,
	buildLatencyHistogramQuery,
	buildOperationsQuery,
	buildServiceEdgesQuery,
	buildServiceSeriesQuery,
	buildServicesQuery,
	type Window,
} from "@/lib/apm/sql";
import {
	RANGE_BUCKET_SEC,
	RANGE_MS,
	apdexOf,
	type ApmRange,
	type DependencyRow,
	type Deploy,
	type ErrorGroup,
	type HistogramBucket,
	type Latency,
	type OperationRow,
	type SeriesPoint,
	type ServiceDetail,
	type ServicesOverview,
	type MapEdge,
	type MapNode,
	type ServiceMap,
	hostMatchesService,
	nodeId,
	telemetrySourceOf,
} from "@/lib/apm/shared";

// SHIELD: APM — reads for the Services views, from the project's own trace
// table. A database no trace has reached yet reads as empty. Each query is
// bounded by time and LIMIT and stops after QUERY_SECONDS; on one service's
// page a part that fails is named in `partial` and the others still show.

export const QUERY_SECONDS = 15;

type Row = Record<string, unknown>;

const num = (v: unknown): number => {
	const n = typeof v === "number" ? v : Number(v);
	return Number.isFinite(n) ? n : 0;
};

const latency = (v: unknown): Latency => {
	const a = Array.isArray(v) ? v.map((x) => Number(x)) : [];
	const at = (i: number) => (Number.isFinite(a[i]) ? a[i] : null);
	return { p50: at(0), p95: at(1), p99: at(2) };
};

/** SHIELD: problems — also read by lib/problems for its trace-derived signals. */
export async function query(tenantId: string, q: { sql: string; params: Record<string, unknown> }): Promise<Row[]> {
	const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
	const scope = await traceReadScope(tenantId);
	const { err, data } = await queryScopedTracesSql(q.sql.replaceAll("__TRACES__", scope.table), scope, tenantId, {
		query_params: q.params,
		clickhouse_settings: { max_execution_time: QUERY_SECONDS },
	});
	if (err) {
		if (isMissingTable(err)) return [];
		throw new Error(typeof err === "string" ? err : "trace read failed");
	}
	return Array.isArray(data) ? (data as Row[]) : [];
}

export const windowOf = (range: ApmRange, now: Date): Window => ({ since: new Date(now.getTime() - RANGE_MS[range]), until: now });

export async function servicesOverview(tenantId: string, range: ApmRange, now = new Date()): Promise<ServicesOverview> {
	const seconds = RANGE_MS[range] / 1000;
	const rows = await query(tenantId, buildServicesQuery("__TRACES__", windowOf(range, now)));
	return {
		range,
		services: rows.map((r) => {
			const requests = num(r.requests);
			return {
				service: String(r.service ?? ""),
				environment: String(r.environment ?? "default"),
				agentKey: computeAgentKey(String(r.cluster ?? "default"), String(r.environment ?? "default"), String(r.service ?? "")),
				requests,
				perSecond: requests / seconds,
				errorRate: requests ? num(r.errors) / requests : 0,
				...latency(r.latency),
				apdex: apdexOf(num(r.satisfied), num(r.tolerating), requests),
				lastSeen: r.lastSeen == null ? null : num(r.lastSeen),
				telemetrySource: telemetrySourceOf(requests, num(r.ebpfRequests)),
				runtime: r.ebpfRuntime ? String(r.ebpfRuntime) : undefined,
			};
		}),
	};
}

function dependencyRows(rows: Row[]): DependencyRow[] {
	const total = rows.reduce((n, r) => n + num(r.totalMs), 0) || 1;
	return rows.map((r) => {
		const calls = num(r.calls);
		return {
			target: String(r.target ?? ""),
			operation: String(r.operation ?? ""),
			calls,
			errorRate: calls ? num(r.errors) / calls : 0,
			...latency(r.latency),
			timeShare: num(r.totalMs) / total,
		};
	});
}

/**
 * One service's page. `extras: false` leaves out errors, the latency spread
 * and deploys (three more reads), for callers that only compare volume and
 * latency.
 */
export async function serviceDetail(tenantId: string, service: string, range: ApmRange, now = new Date(), opts: { extras?: boolean } = {}): Promise<ServiceDetail> {
	const extras = opts.extras !== false;
	const none = Promise.resolve([] as Row[]);
	const w = windowOf(range, now);
	const bucketSec = RANGE_BUCKET_SEC[range];
	const seconds = RANGE_MS[range] / 1000;
	const parts = await Promise.allSettled([
		query(tenantId, buildServiceSeriesQuery("__TRACES__", w, bucketSec, service)),
		query(tenantId, buildOperationsQuery("__TRACES__", w, service)),
		query(tenantId, buildDependenciesQuery("__TRACES__", w, service, "database")),
		query(tenantId, buildDependenciesQuery("__TRACES__", w, service, "external")),
		extras ? query(tenantId, buildErrorsQuery("__TRACES__", w, service)) : none,
		extras ? query(tenantId, buildLatencyHistogramQuery("__TRACES__", w, service)) : none,
		extras ? query(tenantId, buildDeploysQuery("__TRACES__", w, service)) : none,
	]);
	const names = ["series", "operations", "databases", "externals", "errors", "histogram", "deploys"];
	const partial = parts.flatMap((p, i) => (p.status === "rejected" ? [names[i]] : []));
	if (partial.length === parts.length) throw (parts[0] as PromiseRejectedResult).reason;
	const rows = (i: number) => (parts[i].status === "fulfilled" ? (parts[i] as PromiseFulfilledResult<Row[]>).value : []);

	const series: SeriesPoint[] = rows(0).map((r) => {
		const requests = num(r.requests);
		return { at: num(r.at), requests, errorRate: requests ? num(r.errors) / requests : 0, ...latency(r.latency) };
	});
	const opRows = rows(1);
	const opTotal = opRows.reduce((n, r) => n + num(r.totalMs), 0) || 1;
	const operations: OperationRow[] = opRows.map((r) => {
		const requests = num(r.requests);
		return {
			operation: String(r.operation ?? ""),
			requests,
			perSecond: requests / seconds,
			errorRate: requests ? num(r.errors) / requests : 0,
			...latency(r.latency),
			timeShare: num(r.totalMs) / opTotal,
			apdex: apdexOf(num(r.satisfied), num(r.tolerating), requests),
		};
	});
	const errors: ErrorGroup[] = rows(4).map((r) => ({
		operation: String(r.operation ?? ""),
		type: String(r.type ?? ""),
		message: String(r.message ?? ""),
		count: num(r.count),
		lastSeen: num(r.lastSeen) || null,
		traceId: String(r.traceId ?? ""),
		spanId: String(r.spanId ?? ""),
	}));
	const histogram: HistogramBucket[] = rows(5).map((r) => {
		const b = num(r.bucket);
		return { fromMs: 10 ** b, toMs: 10 ** (b + 1 / HISTOGRAM_STEPS_PER_DECADE), requests: num(r.requests), errors: num(r.errors) };
	});
	// A version first seen in the window's first bucket was already running: not a deploy.
	const deploys: Deploy[] = rows(6)
		.map((r) => ({ version: String(r.version ?? ""), at: num(r.firstSeen), revision: String(r.revision ?? "") }))
		.filter((d) => d.version && d.at >= w.since.getTime() + bucketSec * 1000);
	return { service, range, bucketSec, series, operations, databases: dependencyRows(rows(2)), externals: dependencyRows(rows(3)), errors, histogram, deploys, partial };
}

// SHIELD: APM — the service map: services with their own volume, errors and
// latency, the databases and hosts they call, and who calls whom.
export async function serviceMap(tenantId: string, range: ApmRange, now = new Date()): Promise<ServiceMap> {
	const w = windowOf(range, now);
	const seconds = RANGE_MS[range] / 1000;
	const [services, serviceEdges, depEdges] = await Promise.all([
		query(tenantId, buildServicesQuery("__TRACES__", w)),
		query(tenantId, buildServiceEdgesQuery("__TRACES__", w)),
		query(tenantId, buildDependencyEdgesQuery("__TRACES__", w)),
	]);
	const nodes = new Map<string, MapNode>();
	for (const r of services) {
		const name = String(r.service ?? "");
		const requests = num(r.requests);
		const id = nodeId("service", name);
		// One node per service name: the busiest environment's numbers.
		if (nodes.has(id)) continue;
		nodes.set(id, {
			id,
			kind: "service",
			label: name,
			agentKey: computeAgentKey(String(r.cluster ?? "default"), String(r.environment ?? "default"), name),
			perSecond: requests / seconds,
			errorRate: requests ? num(r.errors) / requests : 0,
			p95: latency(r.latency).p95,
			requests,
		});
	}
	const ensureService = (name: string) => {
		const id = nodeId("service", name);
		if (!nodes.has(id)) nodes.set(id, { id, kind: "service", label: name, perSecond: null, errorRate: null, p95: null });
		return id;
	};
	const edge = (source: string, target: string, r: Row): MapEdge => {
		const calls = num(r.calls);
		const p95 = Number(r.p95);
		return { source, target, requests: calls, perSecond: calls / seconds, errorRate: calls ? num(r.errors) / calls : 0, p95: Number.isFinite(p95) ? p95 : null };
	};
	const edges: MapEdge[] = [];
	for (const r of serviceEdges) edges.push(edge(ensureService(String(r.source)), ensureService(String(r.target)), r));
	const serviceNames = new Set([...nodes.values()].map((n) => n.label.toLowerCase()));
	for (const r of depEdges) {
		const target = String(r.target ?? "");
		const kind: MapNode["kind"] = r.kind === "database" || r.kind === "ai" || r.kind === "mcp" ? r.kind : "external";
		// A call to another service is already a service edge.
		if (!target || (kind === "external" && hostMatchesService(target, serviceNames))) continue;
		const id = nodeId(kind, target);
		if (!nodes.has(id)) nodes.set(id, { id, kind, label: target, perSecond: null, errorRate: null, p95: null });
		edges.push(edge(ensureService(String(r.source)), id, r));
	}
	const traced: ServiceMap = { range, nodes: withDependencyTotals([...nodes.values()], edges, seconds), edges };
	// SHIELD: service map from the host — the controllers' connections, when
	// any controller has its service map on. A failed read leaves the trace map.
	try {
		const { readEbpfMap } = await import("@/lib/apm/ebpf-store");
		const ebpf = await readEbpfMap(tenantId, w.since, w.until);
		if (!ebpf.connections.length) return traced;
		return mergeEbpfMap(traced, ebpf.services, ebpf.connections);
	} catch (err) {
		consoleLog(`service map: host connections could not be read: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		return traced;
	}
}

/**
 * SHIELD: problems — a database, host, AI provider or MCP server has no spans
 * of its own: its requests, error rate and slowest caller's p95 are summed
 * from the calls it received, so a failing dependency shows on the map (and
 * can be a problem's root cause) like a service.
 */
export function withDependencyTotals(nodes: MapNode[], edges: MapEdge[], seconds: number): MapNode[] {
	const totals = new Map<string, { calls: number; errors: number; p95: number | null }>();
	for (const e of edges) {
		const t = totals.get(e.target) ?? { calls: 0, errors: 0, p95: null };
		const calls = e.requests ?? 0;
		t.calls += calls;
		t.errors += calls * e.errorRate;
		if (e.p95 != null) t.p95 = Math.max(t.p95 ?? 0, e.p95);
		totals.set(e.target, t);
	}
	return nodes.map((n) => {
		const t = totals.get(n.id);
		if (n.kind === "service" || !t || !t.calls) return n;
		return { ...n, requests: t.calls, perSecond: t.calls / seconds, errorRate: t.errors / t.calls, p95: t.p95 };
	});
}
