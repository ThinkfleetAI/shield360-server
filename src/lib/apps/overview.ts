/**
 * SHIELD: app overview — the reads behind one app's Overview tab. Each part is
 * read only when the caller's role reads that tab's own route, from the same
 * source and as small as it can be (totals, not series), because the overview
 * opens on every visit to an app. A part that fails costs only that part.
 */
import type { AlertScope } from "@/lib/alerts/scope";
import { APP_SECURITY_AGENT_ACCESS, APP_SECURITY_PART_ACCESS, readApplicationSecurity } from "@/lib/application-security/read";
import { APP_SECURITY_PARTS } from "@/lib/application-security/shared";
import { query as traceQuery } from "@/lib/apm/read";
import { RANGE_MS } from "@/lib/apm/shared";
import { buildErrorsQuery, buildServiceTotalsQuery } from "@/lib/apm/sql";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { dataCollector, OTEL_LOGS_TABLE_NAME } from "@/lib/platform/common";
import prisma from "@/lib/prisma";
import { allows } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import type { AppLogs, AppOverview, AppOverviewPart, AppOverviewRange, AppPerformance, AppProblems, AppSecurity } from "./overview-shared";

const TOP_ERRORS = 3;
const PROBLEMS_SHOWN = 3;
const LOG_QUERY_SECONDS = 15;

type Row = Record<string, unknown>;
const num = (v: unknown): number => {
	const n = typeof v === "number" ? v : Number(v);
	return Number.isFinite(n) ? n : 0;
};
const p95Of = (v: unknown): number | null => {
	const a = Array.isArray(v) ? v.map(Number) : [];
	return Number.isFinite(a[1]) ? a[1] : null;
};

/** The permission each part needs: the one its own tab's route checks. */
export const APP_OVERVIEW_ACCESS = { performance: "observability.read", problems: "observability.read", logs: "logs.read", security: "compliance.dataprotection.view" } as const;

async function part<T>(name: string, allowed: boolean, read: () => Promise<T>): Promise<AppOverviewPart<T>> {
	if (!allowed) return { state: "denied" };
	try {
		return { state: "ok", data: await read() };
	} catch (err) {
		consoleLog(`App overview: ${name} unavailable (${err instanceof Error ? err.name : "error"})`);
		return { state: "error" };
	}
}

async function readPerformance(tenantId: string, app: string, since: Date, until: Date, before: Date): Promise<AppPerformance> {
	const [now, prev, errors] = await Promise.all([
		traceQuery(tenantId, buildServiceTotalsQuery("__TRACES__", { since, until }, app)),
		traceQuery(tenantId, buildServiceTotalsQuery("__TRACES__", { since: before, until: since }, app)).catch(() => null),
		traceQuery(tenantId, buildErrorsQuery("__TRACES__", { since, until }, app)).catch(() => [] as Row[]),
	]);
	const r = now[0] ?? {};
	const requests = num(r.requests);
	const pr = prev?.[0];
	const prevRequests = num(pr?.requests);
	return {
		requests,
		errorRate: requests ? num(r.errors) / requests : 0,
		p95: requests ? p95Of(r.latency) : null,
		apdex: requests ? (num(r.satisfied) + num(r.tolerating) / 2) / requests : null,
		previous: prev ? { requests: prevRequests, errorRate: prevRequests ? num(pr?.errors) / prevRequests : 0, p95: prevRequests ? p95Of(pr?.latency) : null } : null,
		topErrors: errors.slice(0, TOP_ERRORS).map((e) => ({ operation: String(e.operation ?? ""), type: String(e.type ?? ""), message: String(e.message ?? ""), count: num(e.count) })),
	};
}

async function readProblems(scope: AlertScope, app: string): Promise<AppProblems> {
	const where = { organisationId: scope.organisationId, projectId: scope.projectId, databaseConfigId: scope.databaseConfigId, status: "open", rootNode: `service:${app}` };
	const [rows, open, critical] = await Promise.all([
		prisma.problem.findMany({ where, orderBy: { startedAt: "desc" }, take: PROBLEMS_SHOWN, select: { id: true, title: true, severity: true, startedAt: true } }),
		prisma.problem.count({ where }),
		prisma.problem.count({ where: { ...where, severity: "critical" } }),
	]);
	return { open, critical, items: rows.map((p) => ({ id: p.id, title: p.title, severity: p.severity, startedAt: p.startedAt.toISOString() })) };
}

/** Shield360's own logs for the app, by severity (OpenTelemetry: 17+ error, 13–16 warning), this window and the one before. */
export function buildAppLogCountsQuery(app: string, since: Date, until: Date, before: Date) {
	return {
		query: [
			"SELECT countIf(Timestamp >= fromUnixTimestamp64Milli({since:Int64})) AS total,",
			"  countIf(Timestamp >= fromUnixTimestamp64Milli({since:Int64}) AND SeverityNumber >= 17) AS errors,",
			"  countIf(Timestamp >= fromUnixTimestamp64Milli({since:Int64}) AND SeverityNumber >= 13 AND SeverityNumber < 17) AS warnings,",
			"  countIf(Timestamp < fromUnixTimestamp64Milli({since:Int64}) AND SeverityNumber >= 17) AS previousErrors",
			`FROM ${OTEL_LOGS_TABLE_NAME}`,
			"WHERE ServiceName = {app:String}",
			"  AND Timestamp >= fromUnixTimestamp64Milli({before:Int64})",
			"  AND Timestamp <= fromUnixTimestamp64Milli({until:Int64})",
		].join("\n"),
		query_params: { app, since: since.getTime(), until: until.getTime(), before: before.getTime() },
	};
}

async function readLogs(tenantId: string, app: string, since: Date, until: Date, before: Date): Promise<AppLogs> {
	const built = buildAppLogCountsQuery(app, since, until, before);
	const { data, err } = await dataCollector({ ...built, clickhouse_settings: { max_execution_time: LOG_QUERY_SECONDS } }, "query", tenantId);
	if (err) {
		if (isMissingTable(err)) return { total: 0, errors: 0, warnings: 0, previousErrors: 0 };
		throw new Error(typeof err === "string" ? err : "log read failed");
	}
	const r = (Array.isArray(data) ? (data[0] as Row) : undefined) ?? {};
	return { total: num(r.total), errors: num(r.errors), warnings: num(r.warnings), previousErrors: num(r.previousErrors) };
}

async function readSecurity(tenantId: string, app: string, permissions: Set<string>, auditor: boolean): Promise<AppSecurity> {
	const list = await readApplicationSecurity(
		{
			databaseConfigId: tenantId,
			can: new Set(APP_SECURITY_PARTS.filter((p) => allows(permissions, APP_SECURITY_PART_ACCESS[p]))),
			canSeeAgents: allows(permissions, APP_SECURITY_AGENT_ACCESS),
			canContain: !auditor && allows(permissions, "agent_authorization.manage"),
		},
		app
	);
	const row = list.apps.find((a) => a.app === app);
	return {
		waf: row?.waf?.status ?? null,
		runtime: row?.runtime?.status ?? null,
		guard: row?.guard?.status ?? null,
		vulnerabilities: row?.vulnerabilities ?? null,
		code: row?.code ?? null,
	};
}

export async function readAppOverview(
	scope: AlertScope,
	caller: { permissions: Set<string>; auditor: boolean },
	app: string,
	range: AppOverviewRange,
	now = new Date()
): Promise<AppOverview> {
	const span = RANGE_MS[range];
	const until = now;
	const since = new Date(now.getTime() - span);
	const before = new Date(since.getTime() - span);
	const can = (key: keyof typeof APP_OVERVIEW_ACCESS) => allows(caller.permissions, APP_OVERVIEW_ACCESS[key]);
	const [performance, problems, logs, security] = await Promise.all([
		part("performance", can("performance"), () => readPerformance(scope.databaseConfigId, app, since, until, before)),
		part("problems", can("problems"), () => readProblems(scope, app)),
		part("logs", can("logs"), () => readLogs(scope.databaseConfigId, app, since, until, before)),
		part("security", can("security"), () => readSecurity(scope.databaseConfigId, app, caller.permissions, caller.auditor)),
	]);
	return { app, range, performance, problems, logs, security, generatedAt: now.toISOString() };
}
