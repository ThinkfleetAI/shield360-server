import { DEFAULT_LOGS_TABLE } from "@/lib/platform/clickhouse/endpoint";
import { LOG_LEVEL_SQL } from "@/lib/platform/logs/severity";
import { logTemplateSql } from "@/lib/behavior/templates";
import type { ServiceDetail } from "@/lib/apm/shared";

// SHIELD: AI analyst — what an investigation may read of an app's own
// telemetry, as aggregates and masked text only (never a request, a prompt or
// a raw log line):
//
//   app health   requests, error rate and p95 in the hour around the alert
//                against the hour before, the operations and dependencies
//                that fail or slow the most (names only: routes, statements'
//                summaries, hosts)
//   app logs     log and error counts in the window, and the most frequent
//                warning and error templates, masked in ClickHouse by the same
//                rules as the behavior engine's new-pattern check (numbers,
//                ids, emails, tokens and secrets become placeholders)
//
// Both are bounded: one app, at most a few hours, LIMITed; reads go through
// the tenant's own background login.

export const LOG_TEMPLATE_LIMIT = 10;
export const MAX_WINDOW_HOURS = 6;
export const MAX_APP_NAME = 256;

export type Sql = { sql: string; params: Record<string, unknown> };

const LEVEL = `(${LOG_LEVEL_SQL})`;

/** The app name an alert names, if any: `app`, then `service`, then `service.name`. */
export function appOfAlert(attributes: unknown): string | null {
	if (!attributes || typeof attributes !== "object" || Array.isArray(attributes)) return null;
	const a = attributes as Record<string, unknown>;
	for (const key of ["app", "service", "service.name", "serviceName"]) {
		const v = a[key];
		if (typeof v === "string" && v.trim() && v.length <= MAX_APP_NAME) return v.trim();
	}
	return null;
}

export function validAppName(value: unknown): string | null {
	return typeof value === "string" && value.trim() && value.trim().length <= MAX_APP_NAME ? value.trim() : null;
}

/** Log volume and errors, then the top warning/error templates, for one app over [from, to). */
export function appLogQueries(app: string, from: Date, to: Date): { counts: Sql; templates: Sql } {
	const params = { app, from: Math.floor(from.getTime() / 1000), to: Math.floor(to.getTime() / 1000) };
	const where = `ServiceName = {app:String} AND TimestampTime >= toDateTime({from:UInt32}) AND TimestampTime < toDateTime({to:UInt32})`;
	return {
		counts: {
			sql: `SELECT count() AS total, countIf(${LEVEL} IN ('error', 'fatal')) AS errors, countIf(${LEVEL} = 'warn') AS warnings
FROM ${DEFAULT_LOGS_TABLE}
WHERE ${where}`,
			params,
		},
		templates: {
			sql: `SELECT ${logTemplateSql("Body")} AS template, ${LEVEL} AS level, count() AS occurrences, toUnixTimestamp(min(TimestampTime)) AS first, toUnixTimestamp(max(TimestampTime)) AS last
FROM ${DEFAULT_LOGS_TABLE}
WHERE ${where} AND ${LEVEL} IN ('warn', 'error', 'fatal')
GROUP BY template, level
HAVING template != ''
ORDER BY occurrences DESC
LIMIT ${LOG_TEMPLATE_LIMIT}`,
			params,
		},
	};
}

export type AppLogSummary = {
	app: string;
	window: { from: string; to: string };
	total: number;
	errors: number;
	warnings: number;
	templates: { template: string; level: string; occurrences: number; first: string | null; last: string | null }[];
};

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const iso = (sec: unknown) => (num(sec) ? new Date(num(sec) * 1000).toISOString() : null);

export function toAppLogSummary(app: string, from: Date, to: Date, counts: Record<string, unknown>[], templates: Record<string, unknown>[]): AppLogSummary {
	const c = counts[0] || {};
	return {
		app,
		window: { from: from.toISOString(), to: to.toISOString() },
		total: num(c.total),
		errors: num(c.errors),
		warnings: num(c.warnings),
		templates: templates.map((r) => ({ template: String(r.template ?? ""), level: String(r.level ?? ""), occurrences: num(r.occurrences), first: iso(r.first), last: iso(r.last) })),
	};
}

export type AppHealthSummary = {
	app: string;
	around: WindowSummary;
	before: WindowSummary;
	worstOperations: { operation: string; requests: number; errorRate: number; p95: number | null }[];
	dependencies: { kind: "database" | "external"; target: string; calls: number; errorRate: number; p95: number | null }[];
};

type WindowSummary = { from: string; to: string; requests: number; errorRate: number; p95: number | null };

/** One hour of a service's detail as totals: requests, error rate and the worst bucket's p95. */
export function windowSummary(detail: ServiceDetail, from: Date, to: Date): WindowSummary {
	const requests = detail.series.reduce((n, p) => n + p.requests, 0);
	const errors = detail.series.reduce((n, p) => n + p.requests * p.errorRate, 0);
	const p95s = detail.series.map((p) => p.p95).filter((v): v is number => typeof v === "number");
	return { from: from.toISOString(), to: to.toISOString(), requests, errorRate: requests ? errors / requests : 0, p95: p95s.length ? Math.max(...p95s) : null };
}

export function toAppHealthSummary(app: string, around: ServiceDetail, before: ServiceDetail, windows: { aroundFrom: Date; aroundTo: Date; beforeFrom: Date; beforeTo: Date }): AppHealthSummary {
	const worstOperations = [...around.operations]
		.sort((a, b) => b.errorRate * b.requests - a.errorRate * a.requests || (b.p95 ?? 0) - (a.p95 ?? 0))
		.slice(0, 5)
		.map((o) => ({ operation: o.operation, requests: o.requests, errorRate: o.errorRate, p95: o.p95 }));
	const dependencies = [
		...around.databases.map((d) => ({ ...d, kind: "database" as const })),
		...around.externals.map((d) => ({ ...d, kind: "external" as const })),
	]
		.sort((a, b) => b.errorRate - a.errorRate || (b.p95 ?? 0) - (a.p95 ?? 0))
		.slice(0, 5)
		.map((d) => ({ kind: d.kind, target: d.target, calls: d.calls, errorRate: d.errorRate, p95: d.p95 }));
	return {
		app,
		around: windowSummary(around, windows.aroundFrom, windows.aroundTo),
		before: windowSummary(before, windows.beforeFrom, windows.beforeTo),
		worstOperations,
		dependencies,
	};
}
