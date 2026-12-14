import getMessage from "@/constants/messages";
import { connectorReadDataCollector } from "@/lib/platform/common";
import { isMissingTelemetryTable, errorMessage } from "@/lib/platform/clickhouse/errors";
import { mayRead, pseudonymKey, revealOf, type QueryPrincipal } from "@/lib/query/access";
import { otelCatalog, staticCatalog } from "@/lib/query/catalog";
import { QueryError, isQueryError } from "@/lib/query/errors";
import { cached, readSettings, takeRateToken } from "@/lib/query/limits";
import { parseQueryRequest, runQueries, type RunDeps } from "@/lib/query/run";
import { OTEL_METRICS, listStaticSources, promName } from "@/lib/query/sources";
import type { BuiltSql } from "@/lib/query/sql";
import { consoleLog } from "@/utils/log";

// SHIELD: query engine — the HTTP side: who is asking, which data source they
// read, and turning every refusal into an answer that says why.
//
// One route serves every workspace (POST /api/query). The page a query comes
// from decides nothing: each source a query names is authorised for the person
// asking (access.ts), so a person holding Engineering and Security can put
// error rate and attack count in one formula, and a person holding only
// Security cannot read Engineering's metrics however the request is written.
// The data source is the caller's own current one; a request cannot name one.

const NO_STORE = { "Cache-Control": "private, no-store" };

export function queryErrorResponse(err: QueryError): Response {
	return Response.json({ err: err.message, error: err.message, code: err.code, ...(err.ref ? { ref: err.ref } : {}) }, { status: err.status, headers: NO_STORE });
}

type Caller = { principal: QueryPrincipal & { organisationId: string }; tenant: string };

async function callerOf(request: Request): Promise<Caller | Response> {
	const m = getMessage();
	// The engine only reads: say so before anything resolves the caller, so a
	// managed-service provider's guard treats the POST as a query (managed/request.ts).
	const { declareRouteAccess } = await import("@/lib/managed/request");
	await declareRouteAccess("dashboard.read");
	const { currentPrincipal } = await import("@/lib/rbac/permissions");
	let principal: QueryPrincipal | null;
	try {
		principal = (await currentPrincipal(request)) as QueryPrincipal | null;
	} catch {
		return Response.json({ err: m.ROLE_CHECK_UNAVAILABLE }, { status: 503, headers: { ...NO_STORE, "Retry-After": "5" } });
	}
	if (!principal) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401, headers: NO_STORE });
	if (!principal.organisationId) return Response.json({ err: m.QUERY_NO_ORGANIZATION }, { status: 403, headers: NO_STORE });
	const { resolveCollectorTenant } = await import("@/lib/platform/collector/tenant-request");
	const [err, tenant] = await resolveCollectorTenant(request);
	if (err || !tenant) return Response.json({ err: err || m.DATABASE_CONFIG_NOT_FOUND }, { status: err === "Unauthorized" ? 401 : 403, headers: NO_STORE });
	return { principal: principal as Caller["principal"], tenant };
}

/** One parameterised read on the tenant's SELECT-only connection, with the engine's limits. */
export async function fetchRows(built: BuiltSql, tenant: string, signal?: AbortSignal): Promise<Record<string, unknown>[]> {
	const { data, err } = await connectorReadDataCollector(
		{
			query: built.sql,
			query_params: built.params,
			clickhouse_settings: readSettings() as never,
			...(signal ? { abort_signal: signal } : {}),
		},
		"query",
		tenant
	);
	if (!err) return (data as Record<string, unknown>[]) || [];
	if (isMissingTelemetryTable(err) || /UNKNOWN_TABLE|doesn't exist|does not exist/i.test(errorMessage(err))) return [];
	const m = getMessage();
	const text = errorMessage(err);
	if (text === m.QUERY_RANGE_TOO_LARGE || /TIMEOUT_EXCEEDED|TOO_MANY_ROWS|Timeout exceeded|Limit for result exceeded|MEMORY_LIMIT/i.test(text)) {
		throw new QueryError(400, "limit", m.QUERY_READ_TOO_HEAVY);
	}
	consoleLog(`Query engine read failed: ${text.slice(0, 300)}`);
	throw new QueryError(503, "unavailable", m.QUERY_SOURCE_UNAVAILABLE);
}

async function rollupCoversFor(tenant: string): Promise<RunDeps["rollupCovers"]> {
	const { rollupReadsEnabled } = await import("@/lib/platform/telemetry/trace-rollups/reads");
	if (!rollupReadsEnabled()) return undefined;
	const { tracesTableRef } = await import("@/lib/platform/traces/clickhouse-read");
	const tracesTable = await tracesTableRef(tenant).catch(() => null);
	// The rollups watch the default traces table only.
	if (tracesTable !== "otel_traces") return undefined;
	const { readCoverage, rangeCovered } = await import("@/lib/platform/telemetry/trace-rollups/coverage");
	return async (fromMs, toMs) => {
		try {
			const coverage = await readCoverage(tracesTable, (query) => connectorReadDataCollector({ query }, "query", tenant), tenant);
			return rangeCovered(coverage.hourly, Math.floor(fromMs / 1000), Math.floor(toMs / 1000));
		} catch {
			return false;
		}
	};
}

/** POST /api/query */
export async function handleQuery(request: Request): Promise<Response> {
	const m = getMessage();
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.QUERY_MALFORMED, code: "malformed" }, { status: 400, headers: NO_STORE });
	}
	const caller = await callerOf(request);
	if (caller instanceof Response) return caller;
	try {
		takeRateToken(caller.principal.organisationId);
		const parsed = parseQueryRequest(body);
		const reveal = await revealOf(caller.principal);
		const salt = pseudonymKey(caller.principal.organisationId);
		const deps: RunDeps = {
			tenant: caller.tenant,
			principal: caller.principal,
			reveal,
			salt,
			fetch: (built) => fetchRows(built, caller.tenant, request.signal),
			otelCatalog: () => otelCatalog(caller.tenant),
			rollupCovers: await rollupCoversFor(caller.tenant),
			signal: request.signal,
		};
		// The person is part of the key: what one may read, another may not.
		const key = JSON.stringify([caller.principal.userId ?? "", caller.tenant, reveal, parsed]);
		const data = await cached(key, () => runQueries(parsed, deps));
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		if (isQueryError(err)) return queryErrorResponse(err);
		consoleLog(`Query engine failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.QUERY_FAILED }, { status: 500, headers: NO_STORE });
	}
}

/**
 * GET /api/query/catalog[?metric=<OTel metric>] — the sources the caller may
 * read (for the editor's source picker and completion), each with its
 * workspace, labels and help; with `metric`, that OTel metric's attribute keys.
 */
export async function handleCatalog(request: Request): Promise<Response> {
	const m = getMessage();
	const caller = await callerOf(request);
	if (caller instanceof Response) return caller;
	try {
		const metric = new URL(request.url).searchParams.get("metric");
		const otelAccess = { name: "otel", workspace: OTEL_METRICS.workspace, module: OTEL_METRICS.module, permission: OTEL_METRICS.permission };
		const readsOtel = await mayRead(caller.principal, otelAccess);
		if (metric !== null) {
			if (!readsOtel) return queryErrorResponse(new QueryError(403, "source_refused", m.QUERY_SOURCE_REFUSED(metric.slice(0, 128))));
			if (!metric || metric.length > 256) return queryErrorResponse(new QueryError(400, "malformed", m.QUERY_MALFORMED));
			return Response.json({ data: { metric, labels: await otelLabels(caller.tenant, metric) } }, { headers: NO_STORE });
		}
		const statics = staticCatalog();
		const allowed: typeof statics = [];
		for (const source of statics) {
			const fixed = listStaticSources().find((s) => s.name === source.name);
			if (fixed && (await mayRead(caller.principal, { name: fixed.name, workspace: fixed.workspace, module: fixed.module, permission: fixed.permission }))) allowed.push(source);
		}
		const otel = readsOtel ? (await otelCatalog(caller.tenant)).map((x) => ({ name: x.name, promName: promName(x.name), type: x.type })) : [];
		return Response.json({ data: { sources: allowed, otel, otelWorkspace: readsOtel ? OTEL_METRICS.workspace : null } }, { headers: NO_STORE });
	} catch (err) {
		if (isQueryError(err)) return queryErrorResponse(err);
		return Response.json({ err: m.QUERY_FAILED }, { status: 500, headers: NO_STORE });
	}
}

/** An OTel metric's label names over the last hour, for completion. */
async function otelLabels(tenant: string, metric: string): Promise<string[]> {
	const parts = await Promise.all(
		Object.values(OTEL_METRICS.tables).map(async (table) => {
			const rows = await fetchRows(
				{
					sql: `SELECT DISTINCT arrayJoin(arrayConcat(mapKeys(Attributes), mapKeys(ResourceAttributes))) AS k FROM ${table} WHERE MetricName = {metric:String} AND TimeUnix > now() - INTERVAL 1 HOUR LIMIT 200`,
					params: { metric },
				},
				tenant
			);
			return rows.map((r) => String(r.k ?? "")).filter(Boolean);
		})
	);
	return Array.from(new Set(parts.flat())).sort();
}
