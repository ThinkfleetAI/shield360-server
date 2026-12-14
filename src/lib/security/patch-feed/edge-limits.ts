import prisma from "@/lib/prisma";
import { bodyLimitFromP99, EDGE_LIMIT_BOUNDS, EDGE_LIMIT_SAFE_DEFAULTS, REQUEST_LIMITS_CAPABILITY, type EdgeLimitKey } from "@/lib/platform/edge/request-limits";
import { EDGE_SERVICE } from "@/lib/security/edge-traffic/shared";
import { consoleLog } from "@/utils/log";

// SHIELD: per-route request limits — the reads virtual patching needs for
// the edge_limits layer (protect.ts planEdgeLimits): whether Edge here
// enforces limits at all, and what each route really sees, so the limits it
// switches on (in monitor) fit the route. Server only.

/** An instance counts when it reported within this long. */
export const LIMITS_INSTANCE_WINDOW_MS = 24 * 60 * 60 * 1000;
/** How far back the request sizes are read. */
export const LIMITS_SIZE_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_SIZE_ROUTES = 64;

/**
 * Whether Edge in this environment enforces request limits: every instance
 * that reported within a day, not revoked, says it reads edgeWaf.limits (an
 * older one would forward what the limit is said to cover), and at least one
 * did.
 */
export async function edgeLimitsSupported(databaseConfigId: string, now = new Date()): Promise<boolean> {
	const rows = await prisma.edgeInstance.findMany({
		where: { databaseConfigId, lastHeartbeatAt: { gte: new Date(now.getTime() - LIMITS_INSTANCE_WINDOW_MS) } },
		select: { deviceId: true, capabilities: true },
		take: 500,
	});
	if (!rows.length) return false;
	const revoked = await prisma.collectorDevice.findMany({
		where: { databaseConfigId, id: { in: rows.map((r) => r.deviceId) }, revokedAt: { not: null } },
		select: { id: true },
	});
	const gone = new Set(revoked.map((d) => d.id));
	const live = rows.filter((r) => !gone.has(r.deviceId));
	return live.length > 0 && live.every((r) => Array.isArray(r.capabilities) && r.capabilities.includes(REQUEST_LIMITS_CAPABILITY));
}

/** The 99th percentile request body per route over the last day, from Edge's request spans. Bound parameters only. */
export function routeBodyP99Query(table: string, routes: string[], now: Date): { sql: string; params: Record<string, unknown> } {
	return {
		sql: `SELECT SpanAttributes['shield360.edge.route'] AS route, quantile(0.99)(toUInt64OrZero(SpanAttributes['http.request.body.size'])) AS p99, count() AS requests
			FROM ${table}
			WHERE Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9)
				AND ServiceName = {service:String} AND SpanKind IN ('Server', 'SPAN_KIND_SERVER')
				AND SpanAttributes['shield360.edge.route'] IN {routes:Array(String)}
			GROUP BY route LIMIT ${MAX_SIZE_ROUTES}`,
		params: {
			start: Math.floor((now.getTime() - LIMITS_SIZE_WINDOW_MS) / 1000),
			end: Math.ceil(now.getTime() / 1000),
			service: EDGE_SERVICE,
			routes: routes.slice(0, MAX_SIZE_ROUTES),
		},
	};
}

/** Each route's p99 request body (bytes); a route Edge has not reported, or a failed read, is absent. */
export async function readRouteBodyP99(databaseConfigId: string, routes: string[], now = new Date()): Promise<Record<string, number>> {
	if (!routes.length) return {};
	try {
		// Loaded on use: the traces reader pulls in the data source and session code the other reads here never need.
		const { queryScopedTracesSql, traceReadScope } = await import("@/lib/platform/traces/clickhouse-read");
		const scope = await traceReadScope(databaseConfigId);
		const { sql, params } = routeBodyP99Query(scope.table, routes, now);
		const { data, err } = await queryScopedTracesSql(sql, scope, databaseConfigId, { query_params: params });
		if (err || !Array.isArray(data)) return {};
		const out: Record<string, number> = {};
		for (const row of data as Record<string, unknown>[]) {
			const route = typeof row.route === "string" ? row.route : "";
			const p99 = Number(row.p99);
			// A handful of requests says little about the 99th percentile.
			if (route && Number.isFinite(p99) && p99 >= 0 && Number(row.requests) >= 100) out[route] = p99;
		}
		return out;
	} catch (err) {
		consoleLog(`Known CVEs: Edge request sizes unavailable (${err instanceof Error ? err.name : "error"})`);
		return {};
	}
}

/**
 * The value virtual patching sets for one limit on one route: the body limit
 * from the route's observed p99 when Edge reported one (request-limits.ts
 * bodyLimitFromP99), every other limit at its documented safe default.
 */
export function suggestedLimit(key: EdgeLimitKey, p99: number | undefined): number {
	const v = key === "bodyBytes" ? bodyLimitFromP99(p99) : EDGE_LIMIT_SAFE_DEFAULTS[key];
	const b = EDGE_LIMIT_BOUNDS[key];
	return Math.min(Math.max(v, b.min), b.max);
}
