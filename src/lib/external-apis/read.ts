/**
 * SHIELD: external APIs — the reads behind the External APIs page: every
 * third-party host the project's services call, and one host in depth. From
 * the project's own trace table (apm/read.ts query: the caller's data source,
 * a missing table reads as empty, 15 s at most per query).
 *
 * Cost is read only for a caller who may see costs. An AI host's cost is the
 * priced model usage its calls recorded — app cost's own per-call figure,
 * coding agents left out — and the overview carries the same window's
 * application usage from app cost's read (spend/app-cost.ts readAppUsage) so
 * the page can show how much of it the hosts account for. Any other host is
 * priced from the price an admin set for it (prices.ts). Both are estimates.
 */
import { EXCLUDE_CODING_AGENT_WHERE } from "@/helpers/server/platform";
import { query } from "@/lib/apm/read";
import type { ApmRange, Latency } from "@/lib/apm/shared";
import { readAppUsage } from "@/lib/platform/spend/app-cost";
import { appCostExprs } from "@/lib/platform/spend/app-cost-rollup";
import { billingVendorOf } from "@/lib/platform/spend/types";
import { consoleLog } from "@/utils/log";
import { listHostPrices } from "./prices";
import {
	EXTERNAL_API_BUCKET_SEC,
	RANGE_MS,
	hostCost,
	type CostAccess,
	type ExternalApiDetail,
	type ExternalApiRow,
	type ExternalApisOverview,
	type HostCaller,
	type HostEndpoint,
	type HostPrice,
	type HostSample,
	type HostSeriesPoint,
	type StatusCount,
} from "./shared";
import { buildHostBreakdownQuery, buildHostEndpointsQuery, buildHostSamplesQuery, buildHostSeriesQuery, buildHostsQuery, type CostExprs, type Window } from "./sql";

type Row = Record<string, unknown>;

export type ExternalApiCaller = {
	/** The data source (one ClickHouse database per project environment). */
	databaseConfigId: string;
	projectId: string;
	canSeeCosts: boolean;
	canManagePrices: boolean;
};

const MAX_HOSTS = 200;
const TOP_STATUSES = 3;

const num = (v: unknown): number => {
	const n = typeof v === "number" ? v : Number(v);
	return Number.isFinite(n) ? n : 0;
};
const flag = (v: unknown): boolean => v === true || num(v) === 1;
const latency = (v: unknown): Latency => {
	const a = Array.isArray(v) ? v.map((x) => Number(x)) : [];
	const at = (i: number) => (Number.isFinite(a[i]) ? a[i] : null);
	return { p50: at(0), p95: at(1), p99: at(2) };
};

/** sumMap's ([codes], [counts]) as status counts, busiest first; spans with no status left out. */
export function statusCounts(...maps: unknown[]): StatusCount[] {
	const total = new Map<string, number>();
	for (const m of maps) {
		if (!Array.isArray(m) || !Array.isArray(m[0]) || !Array.isArray(m[1])) continue;
		(m[0] as unknown[]).forEach((code, i) => {
			const c = String(code ?? "");
			if (c) total.set(c, (total.get(c) ?? 0) + num((m[1] as unknown[])[i]));
		});
	}
	return [...total.entries()].map(([code, calls]) => ({ code, calls })).sort((a, b) => b.calls - a.calls || a.code.localeCompare(b.code));
}

/** What the queries need from the trace mapping: app cost's cost and provider expressions. */
function costExprs(): CostExprs {
	const e = appCostExprs();
	return { cost: e.cost, provider: e.provider };
}

export const windowOf = (range: ApmRange, now: Date): Window => ({ since: new Date(now.getTime() - RANGE_MS[range]), until: now });

/**
 * One row per host from the query's rows (one per host and kind). When a host
 * has model calls, its calls, errors and latency are the model calls' — the
 * HTTP span each one makes underneath is the same call — and its status codes
 * come from both. Cost is added by the caller.
 */
export type HostAggregate = Omit<ExternalApiRow, "cost"> & { usage: number };

export function mergeHostRows(rows: Row[], seconds: number): HostAggregate[] {
	const byHost = new Map<string, Row[]>();
	for (const r of rows) {
		const host = String(r.host ?? "");
		if (!host) continue;
		(byHost.get(host) ?? byHost.set(host, []).get(host)!).push(r);
	}
	return [...byHost.entries()].map(([host, list]) => {
		const model = list.find((r) => flag(r.ai));
		const main = model ?? list[0];
		const calls = num(main.calls);
		const errors = num(main.errors);
		const services = [...new Set(list.flatMap((r) => (Array.isArray(r.services) ? r.services.map(String) : [])))].sort();
		const lastSeen = Math.max(...list.map((r) => num(r.lastSeen)));
		return {
			host,
			kind: model ? ("ai" as const) : ("api" as const),
			provider: model ? String(model.provider ?? "") : "",
			calls,
			perSecond: calls / seconds,
			errors,
			errorRate: calls ? errors / calls : 0,
			...latency(main.latency),
			statusCodes: statusCounts(...list.map((r) => r.statuses)).slice(0, TOP_STATUSES),
			services,
			serviceCount: Math.max(services.length, ...list.map((r) => num(r.serviceCount))),
			lastSeen: lastSeen > 0 ? lastSeen : null,
			usage: list.reduce((n, r) => n + num(r.usage), 0),
		};
	});
}

async function pricesOf(projectId: string): Promise<Map<string, HostPrice>> {
	return new Map((await listHostPrices(projectId)).map((p) => [p.host, p]));
}

export async function readExternalApis(
	caller: ExternalApiCaller,
	options: { range: ApmRange; service: string | null; errorsOnly: boolean },
	now = new Date()
): Promise<ExternalApisOverview> {
	const w = windowOf(options.range, now);
	const seconds = RANGE_MS[options.range] / 1000;
	const rows = await query(caller.databaseConfigId, buildHostsQuery("__TRACES__", w, costExprs(), EXCLUDE_CODING_AGENT_WHERE, { service: options.service }));
	const merged = mergeHostRows(rows, seconds);
	const partial: string[] = [];

	let costs: CostAccess = caller.canSeeCosts ? "ok" : "denied";
	let prices = new Map<string, HostPrice>();
	let ledger: ExternalApisOverview["ledger"] = null;
	if (caller.canSeeCosts) {
		const [priceRead, usageRead] = await Promise.allSettled([
			pricesOf(caller.projectId),
			merged.some((r) => r.usage > 0) ? readAppUsage(caller.databaseConfigId, { start: w.since, end: w.until }, options.service ? { app: options.service } : {}) : Promise.resolve([]),
		]);
		if (priceRead.status === "fulfilled") prices = priceRead.value;
		else {
			costs = "error";
			consoleLog(`External APIs: prices unavailable (${priceRead.reason instanceof Error ? priceRead.reason.name : "error"})`);
		}
		const covered = merged.reduce((n, r) => n + r.usage, 0);
		if (usageRead.status === "fulfilled") ledger = { amount: usageRead.value.reduce((n, r) => n + r.amount, 0), covered };
		else partial.push("ledger");
	}

	const hosts: ExternalApiRow[] = merged
		.filter((r) => !options.errorsOnly || r.errors > 0)
		.slice(0, MAX_HOSTS)
		.map(({ usage, ...r }) => ({
			...r,
			cost: costs === "denied" ? null : hostCost({ usage, vendor: r.provider ? billingVendorOf(r.provider) : undefined, calls: r.calls, price: prices.get(r.host) ?? null }),
		}));
	return { range: options.range, service: options.service, errorsOnly: options.errorsOnly, hosts, costs, ledger, canManagePrices: caller.canManagePrices, partial };
}

async function part<T>(name: string, partial: string[], read: () => Promise<T>, fallback: T): Promise<T> {
	try {
		return await read();
	} catch (err) {
		consoleLog(`External API detail: ${name} unavailable (${err instanceof Error ? err.name : "error"})`);
		partial.push(name);
		return fallback;
	}
}

export async function readExternalApi(caller: ExternalApiCaller, host: string, options: { range: ApmRange; service: string | null }, now = new Date()): Promise<ExternalApiDetail> {
	const w = windowOf(options.range, now);
	const bucketSec = EXTERNAL_API_BUCKET_SEC[options.range] ?? 60;
	const e = costExprs();
	const filter = { service: options.service };
	const partial: string[] = [];
	const t = caller.databaseConfigId;
	const [series, endpoints, breakdown, samples, priceMap] = await Promise.all([
		part("series", partial, () => query(t, buildHostSeriesQuery("__TRACES__", w, bucketSec, e, EXCLUDE_CODING_AGENT_WHERE, host, filter)), [] as Row[]),
		part("endpoints", partial, () => query(t, buildHostEndpointsQuery("__TRACES__", w, e, EXCLUDE_CODING_AGENT_WHERE, host, filter)), [] as Row[]),
		part("breakdown", partial, () => query(t, buildHostBreakdownQuery("__TRACES__", w, e, EXCLUDE_CODING_AGENT_WHERE, host, filter)), [] as Row[]),
		part("samples", partial, () => query(t, buildHostSamplesQuery("__TRACES__", w, e, EXCLUDE_CODING_AGENT_WHERE, host, filter)), [] as Row[]),
		caller.canSeeCosts ? pricesOf(caller.projectId).catch(() => null) : Promise.resolve(new Map<string, HostPrice>()),
	]);
	const costs: CostAccess = !caller.canSeeCosts ? "denied" : priceMap ? "ok" : "error";
	const price = priceMap?.get(host) ?? null;

	// The same rule as the list: a host with model calls is read by them.
	const ai = [...series, ...endpoints, ...breakdown, ...samples].some((r) => flag(r.ai));
	const kept = (rows: Row[]) => rows.filter((r) => flag(r.ai) === ai);

	const points = new Map<number, HostSeriesPoint>();
	for (const r of kept(series)) points.set(num(r.at), { at: num(r.at), calls: num(r.calls), errors: num(r.errors), ...latency(r.latency) });

	const endpointRows: HostEndpoint[] = kept(endpoints).map((r) => {
		const calls = num(r.calls);
		return { endpoint: String(r.endpoint ?? ""), calls, errors: num(r.errors), errorRate: calls ? num(r.errors) / calls : 0, ...latency(r.latency) };
	});

	// Status codes from every span (the HTTP spans under model calls carry them); callers from the kept kind.
	const statuses = new Map<string, number>();
	for (const r of breakdown) {
		const code = String(r.status ?? "");
		if (code) statuses.set(code, (statuses.get(code) ?? 0) + num(r.calls));
	}
	const callers = new Map<string, { calls: number; errors: number; usage: number }>();
	let usage = 0;
	for (const r of kept(breakdown)) {
		const s = String(r.service ?? "");
		const c = callers.get(s) ?? { calls: 0, errors: 0, usage: 0 };
		c.calls += num(r.calls);
		c.errors += num(r.errors);
		c.usage += num(r.usage);
		usage += num(r.usage);
		callers.set(s, c);
	}
	const totalCalls = [...callers.values()].reduce((n, c) => n + c.calls, 0);
	const provider = String(kept(breakdown).find((r) => r.provider)?.provider ?? "");
	const vendor = ai && provider ? billingVendorOf(provider) : undefined;
	const callerRows: HostCaller[] = [...callers.entries()]
		.map(([service, c]) => ({
			service,
			calls: c.calls,
			errors: c.errors,
			errorRate: c.calls ? c.errors / c.calls : 0,
			cost: costs === "denied" ? null : hostCost({ usage: c.usage, vendor, calls: c.calls, price }),
		}))
		.sort((a, b) => b.calls - a.calls);

	const sampleRows: HostSample[] = kept(samples)
		.map((r) => ({
			at: num(r.at),
			service: String(r.service ?? ""),
			endpoint: String(r.endpoint ?? ""),
			status: String(r.status ?? ""),
			durationMs: num(r.durationMs),
			error: flag(r.error),
			traceId: String(r.traceId ?? ""),
			spanId: String(r.spanId ?? ""),
		}))
		.sort((a, b) => Number(b.error) - Number(a.error) || b.durationMs - a.durationMs);

	return {
		host,
		range: options.range,
		service: options.service,
		bucketSec,
		series: [...points.values()].sort((a, b) => a.at - b.at),
		endpoints: endpointRows,
		statusCodes: [...statuses.entries()].map(([code, calls]) => ({ code, calls })).sort((a, b) => b.calls - a.calls),
		callers: callerRows,
		samples: sampleRows,
		cost: costs === "denied" ? null : hostCost({ usage, vendor, calls: totalCalls, price: price ? { price: price.price, unit: price.unit } : null }),
		costs,
		partial,
	};
}

