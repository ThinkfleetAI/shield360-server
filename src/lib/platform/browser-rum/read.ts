import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { siblingTableFor } from "@/lib/platform/telemetry/table-ref";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import {
	buildErrorGroupsQuery,
	buildHostsQuery,
	buildPagesQuery,
	buildPageVitalsQuery,
	buildSlowLoadsQuery,
	buildSlowRequestsQuery,
	buildViewsQuery,
	buildVitalsQuery,
	type Filter,
	type Query,
	type Window,
} from "./sql";
import { BROWSER_RANGE_MS, VITALS, rateVital, type BrowserOverview, type BrowserRange, type ErrorGroupRow, type HostRow, type PageDetail, type PageRow, type VitalSummary } from "./shared";

// SHIELD: browser monitoring (RUM) — reads for the Browser tab, from the
// project's own traces and logs tables. A database no browser has reached
// reads as empty. Each query is bounded (sql.ts) and stops after
// QUERY_SECONDS.

export const QUERY_SECONDS = 15;

type Row = Record<string, unknown>;

const num = (v: unknown): number => {
	const n = typeof v === "number" ? v : Number(v);
	return Number.isFinite(n) ? n : 0;
};
const maybe = (v: unknown): number | null => {
	if (v === null || v === undefined || v === "") return null;
	const n = typeof v === "number" ? v : Number(v);
	return Number.isFinite(n) ? n : null;
};

async function query(tenantId: string, q: Query, table: "traces" | "logs"): Promise<Row[]> {
	const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
	const scope = await traceReadScope(tenantId);
	const sql = q.sql.replaceAll("__TRACES__", scope.table).replaceAll("__LOGS__", siblingTableFor(scope.table, OTEL_TABLES.logs));
	const { err, data } = await queryScopedTracesSql(sql, scope, tenantId, { query_params: q.params, clickhouse_settings: { max_execution_time: QUERY_SECONDS } });
	if (err) {
		if (isMissingTable(err)) return [];
		throw new Error(typeof err === "string" ? `browser ${table} read failed` : "browser read failed");
	}
	return Array.isArray(data) ? (data as Row[]) : [];
}

/** Rounded to 1/`scale`; null stays null. */
const rounded = (v: unknown, scale: number): number | null => {
	const n = maybe(v);
	return n === null ? null : Math.round(n * scale) / scale;
};

export const windowOf = (range: BrowserRange, now: Date): Window => ({ since: new Date(now.getTime() - BROWSER_RANGE_MS[range]), until: now });

function vitalsOf(rows: Row[]): { vitals: VitalSummary[]; errors: number } {
	const by = new Map(rows.map((r) => [String(r.name ?? ""), r]));
	const vitals = VITALS.map((name) => {
		const r = by.get(name);
		const p75 = r ? maybe(r.p75) : null;
		const rounded = p75 === null ? null : name === "CLS" ? Math.round(p75 * 1000) / 1000 : Math.round(p75);
		return { name, p75: rounded, rating: rateVital(name, rounded), samples: num(r?.samples), good: num(r?.good), needsImprovement: num(r?.needs), poor: num(r?.poor) };
	});
	return { vitals, errors: num(by.get("__errors")?.samples) };
}

function errorGroups(rows: Row[]): ErrorGroupRow[] {
	return rows.map((r) => {
		const traceId = String(r.traceId ?? "");
		const spanId = String(r.spanId ?? "");
		const stack = String(r.stack ?? "")
			.split("\n")
			.slice(0, 8)
			.join("\n");
		return {
			fingerprint: String(r.fingerprint ?? ""),
			type: String(r.type ?? "") || "Error",
			message: String(r.message ?? ""),
			stack,
			count: num(r.count),
			pages: num(r.pages),
			sessions: num(r.sessions),
			firstSeen: num(r.firstSeen),
			lastSeen: num(r.lastSeen),
			example: traceId && spanId ? { traceId, spanId, path: String(r.examplePath ?? "") } : null,
		};
	});
}

export async function browserOverview(tenantId: string, range: BrowserRange, filter: Filter = {}, now = new Date()): Promise<BrowserOverview> {
	const w = windowOf(range, now);
	const [views, vitals, pages, pageVitals, hosts] = await Promise.all([
		query(tenantId, buildViewsQuery(w, filter), "traces"),
		query(tenantId, buildVitalsQuery(w, filter), "logs"),
		query(tenantId, buildPagesQuery(w, filter), "traces"),
		query(tenantId, buildPageVitalsQuery(w, filter), "logs"),
		query(tenantId, buildHostsQuery(w, filter), "traces"),
	]);
	const v = views[0] ?? {};
	const pageViews = num(v.views);
	const { vitals: summary, errors } = vitalsOf(vitals);
	// The same path on two domains is two pages.
	const pageKey = (host: unknown, path: unknown) => `${String(host ?? "")}\u0000${String(path ?? "") || "/"}`;
	const perPage = new Map(pageVitals.map((r) => [pageKey(r.host, r.path), r]));
	const rows: PageRow[] = pages.map((r) => {
		const path = String(r.path ?? "") || "/";
		const host = String(r.host ?? "");
		const pv = perPage.get(pageKey(host, path));
		return {
			host,
			path,
			views: num(r.views),
			loadP75: num(r.loads) ? Math.round(num(r.loadP75)) : null,
			lcpP75: rounded(pv?.lcp, 1),
			inpP75: rounded(pv?.inp, 1),
			clsP75: rounded(pv?.cls, 1000),
			errors: num(pv?.errors),
		};
	});
	return {
		range,
		services: Array.isArray(v.services) ? (v.services as unknown[]).map(String).filter(Boolean).sort() : [],
		pageViews,
		sessions: num(v.sessions),
		errors,
		errorRate: pageViews ? errors / pageViews : 0,
		vitals: summary,
		pages: rows,
		hosts: hosts.map(
			(r): HostRow => ({ host: String(r.host ?? ""), views: num(r.views), sessions: num(r.sessions), pages: num(r.pages), loadP75: num(r.loads) ? Math.round(num(r.loadP75)) : null }),
		),
	};
}

export async function browserErrors(tenantId: string, range: BrowserRange, filter: Filter = {}, now = new Date()): Promise<ErrorGroupRow[]> {
	return errorGroups(await query(tenantId, buildErrorGroupsQuery(windowOf(range, now), filter), "logs"));
}

export async function browserPage(tenantId: string, range: BrowserRange, filter: Filter & { path: string }, now = new Date()): Promise<PageDetail> {
	const w = windowOf(range, now);
	const [views, vitals, loads, requests, errors] = await Promise.all([
		query(tenantId, buildViewsQuery(w, filter), "traces"),
		query(tenantId, buildVitalsQuery(w, filter), "logs"),
		query(tenantId, buildSlowLoadsQuery(w, filter), "traces"),
		query(tenantId, buildSlowRequestsQuery(w, filter), "traces"),
		query(tenantId, buildErrorGroupsQuery(w, filter, 20), "logs"),
	]);
	return {
		range,
		path: filter.path,
		views: num(views[0]?.views),
		vitals: vitalsOf(vitals).vitals,
		loads: loads.map((r) => ({ traceId: String(r.traceId ?? ""), spanId: String(r.spanId ?? ""), at: num(r.at), durationMs: Math.round(num(r.durationMs)), navigation: String(r.navigation ?? "") })),
		requests: requests.map((r) => ({
			traceId: String(r.traceId ?? ""),
			spanId: String(r.spanId ?? ""),
			at: num(r.at),
			durationMs: Math.round(num(r.durationMs)),
			method: String(r.method ?? ""),
			url: String(r.url ?? ""),
			status: maybe(r.status),
			error: r.error === true || r.error === 1 || r.error === "1",
		})),
		errors: errorGroups(errors),
	};
}

/** The filters a request may set, validated; null when one is malformed. */
export function parseFilter(params: URLSearchParams): Filter | null {
	const service = params.get("service");
	const path = params.get("path");
	const host = params.get("host");
	if (service !== null && (service.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._\-/ ]{0,127}$/.test(service))) return null;
	if (path !== null && (path.length > 512 || !path.startsWith("/"))) return null;
	// SHIELD: websites by domain — a hostname (letters, digits, dots, hyphens; an IPv6 literal in brackets).
	if (host !== null && host !== "" && (host.length > 253 || !/^(\[[0-9a-fA-F:]+\]|[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?)$/.test(host))) return null;
	return { service: service || null, path: path || null, host: host ? host.toLowerCase() : null };
}

