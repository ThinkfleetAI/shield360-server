import { connectorReadDataCollector } from "@/lib/platform/common";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import {
	buildAppHealthQuery,
	buildCurrentQuery,
	buildNetworkQuery,
	buildSeriesQuery,
	metricNames,
	type InfraFilter,
	type InfraMetric,
	type Window,
} from "@/lib/infrastructure/sql";
import type { InfraEntity, InfraOverview, InfraRange, InfraSeries } from "@/lib/infrastructure/shared";
// SHIELD: resource merging — each machine once in the list.
import { buildHostIdentityQuery } from "@/lib/resources/sql";
import { hostResourcesByName, mergeEntityRows } from "@/lib/resources/entities";

// SHIELD: infrastructure — reads for the Infrastructure view, from the
// project's own ClickHouse (the config the caller is in). A database no
// metric has reached yet (no table) reads as empty. Each query is bounded by
// time and LIMIT and stops after QUERY_SECONDS.

export const QUERY_SECONDS = 15;

/** SHIELD: resource merging — the host-keyed metrics whose senders the list's identity read looks at. */
const HOST_IDENTITY_METRICS: InfraMetric[] = ["cpu", "memory", "disk", "process_cpu", "process_memory"];

export const RANGES: Record<InfraRange, { ms: number; bucketSec: number }> = {
	"1h": { ms: 3_600_000, bucketSec: 60 },
	"6h": { ms: 6 * 3_600_000, bucketSec: 300 },
	"24h": { ms: 86_400_000, bucketSec: 900 },
	"7d": { ms: 7 * 86_400_000, bucketSec: 3_600 },
};

export const windowOf = (range: InfraRange, now: Date): Window => ({ since: new Date(now.getTime() - RANGES[range].ms), until: now });

type Row = Record<string, unknown>;

export async function read(tenantId: string, query: { sql: string; params: Record<string, unknown> }): Promise<Row[]> {
	const { err, data } = await connectorReadDataCollector(
		{ query: query.sql, query_params: query.params, clickhouse_settings: { max_execution_time: QUERY_SECONDS } },
		"query",
		tenantId
	);
	if (err && isMissingTable(err)) return [];
	if (err) throw new Error(typeof err === "string" ? err.slice(0, 200) : "Infrastructure metrics could not be read.");
	return Array.isArray(data) ? (data as Row[]) : [];
}

export const num = (v: unknown): number | null => {
	const n = typeof v === "string" ? Number(v) : v;
	return typeof n === "number" && Number.isFinite(n) ? n : null;
};

export const timeOf = (v: unknown): string | null => {
	if (typeof v !== "string" || !v) return null;
	const date = new Date(`${v.replace(" ", "T").replace(/(\.\d{3})\d*$/, "$1")}Z`);
	return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

async function current(tenantId: string, metric: InfraMetric, w: Window, filter: InfraFilter) {
	const rows = await read(tenantId, buildCurrentQuery(metric, w, filter));
	return rows.map((r) => ({
		entity: String(r.entity ?? ""),
		services: Array.isArray(r.services) ? (r.services as unknown[]).map(String) : [],
		value: num(r.value),
		lastSeen: timeOf(r.lastSeen),
	}));
}

/** Hosts, containers and processes with their latest readings, and the top consumers. */
export async function infraOverview(tenantId: string, range: InfraRange, filter: InfraFilter, now = new Date()): Promise<InfraOverview> {
	const w = windowOf(range, now);
	const [cpu, memory, disk, network, containerCpu, containerMemory, processCpu, processMemory, eventLoop, identity] = await Promise.all([
		current(tenantId, "cpu", w, filter),
		current(tenantId, "memory", w, filter),
		current(tenantId, "disk", w, filter),
		read(tenantId, buildNetworkQuery(w, filter)),
		current(tenantId, "container_cpu", w, filter),
		current(tenantId, "container_memory", w, filter),
		current(tenantId, "process_cpu", w, filter),
		current(tenantId, "process_memory", w, filter),
		current(tenantId, "event_loop", w, filter),
		// SHIELD: resource merging — a refinement: without it, hosts list by name as before.
		read(tenantId, buildHostIdentityQuery(w, HOST_IDENTITY_METRICS.flatMap(metricNames))).catch(() => [] as Row[]),
	]);
	const byName = hostResourcesByName(identity);

	const merge = (lists: { key: keyof InfraEntity; rows: { entity: string; services: string[]; value: number | null; lastSeen: string | null }[] }[]) => {
		const byName = new Map<string, InfraEntity>();
		for (const { key, rows } of lists) {
			for (const r of rows) {
				const e = byName.get(r.entity) || { name: r.entity, services: [], lastSeen: null };
				e.services = Array.from(new Set([...e.services, ...r.services])).slice(0, 5);
				if (!e.lastSeen || (r.lastSeen && r.lastSeen > e.lastSeen)) e.lastSeen = r.lastSeen;
				(e as Record<string, unknown>)[key] = r.value;
				byName.set(r.entity, e);
			}
		}
		return Array.from(byName.values());
	};

	const hosts = merge([
		{ key: "cpu", rows: cpu },
		{ key: "memory", rows: memory },
		{ key: "disk", rows: disk },
	]);
	for (const n of network) {
		const host = hosts.find((h) => h.name === String(n.entity));
		if (host) {
			host.receiveBps = num(n.receiveBps);
			host.transmitBps = num(n.transmitBps);
		}
	}
	const mergedHosts = mergeEntityRows(hosts, byName);
	const containers = merge([
		{ key: "cpu", rows: containerCpu },
		{ key: "memoryBytes", rows: containerMemory },
	]);
	const processes = mergeEntityRows(
		merge([
			{ key: "cpu", rows: processCpu },
			{ key: "memoryBytes", rows: processMemory },
			{ key: "eventLoopSeconds", rows: eventLoop },
		]),
		byName
	);
	const top = (list: InfraEntity[], key: "cpu" | "memory" | "memoryBytes") =>
		list
			.filter((e) => typeof e[key] === "number")
			.sort((a, b) => (b[key] as number) - (a[key] as number))
			.slice(0, 5)
			.map((e) => ({ name: e.name, value: e[key] as number }));
	return {
		range,
		hosts: mergedHosts,
		containers,
		processes,
		top: { cpu: top(mergedHosts, "cpu"), memory: top(mergedHosts, "memory"), containerMemory: top(containers, "memoryBytes") },
		services: Array.from(new Set([...mergedHosts, ...containers, ...processes].flatMap((e) => e.services))).sort().slice(0, 100),
	};
}

/** SHIELD: Command — a host reading at or above this share (CPU, memory or disk) strains the apps on it. */
export const STRAIN_SHARE = 0.9;
/** SHIELD: Command — how far back the strain check looks; the latest five minutes of it decide. */
export const STRAIN_LOOKBACK_MS = 15 * 60_000;

/**
 * SHIELD: Command — the queries for a small health flag per app
 * (service.name) of one data source: each host metric's latest readings over
 * the last few minutes. Built without running them, so the caller reads them
 * on the connection it chooses (the organization-wide view reads listed
 * configs directly, lib/command/clickhouse.ts). Three bounded queries.
 */
export function strainQueries(now = new Date()): { sql: string; params: Record<string, unknown> }[] {
	const w: Window = { since: new Date(now.getTime() - STRAIN_LOOKBACK_MS), until: now };
	return (["cpu", "memory", "disk"] as const).map((metric) => buildCurrentQuery(metric, w, {}));
}

/**
 * SHIELD: Command — the flag from those queries' rows: "strained" when a host
 * an app runs on reads at or above STRAIN_SHARE of CPU, memory or disk, else
 * "ok". Apps that report no host metrics are absent.
 */
export function strainByService(rows: Row[]): Map<string, "ok" | "strained"> {
	const out = new Map<string, "ok" | "strained">();
	for (const r of rows) {
		const value = num(r.value);
		const strained = value !== null && value >= STRAIN_SHARE;
		const services = Array.isArray(r.services) ? (r.services as unknown[]).map(String) : [];
		for (const service of services) {
			if (!service) continue;
			if (strained) out.set(service, "strained");
			else if (!out.has(service)) out.set(service, "ok");
		}
	}
	return out;
}

/** A metric's series for the busiest entities, and (when asked) the app's requests, errors and p95 on the same axis. */
export async function infraSeries(
	tenantId: string,
	metric: InfraMetric,
	range: InfraRange,
	filter: InfraFilter,
	entities: string[],
	withApp: boolean,
	now = new Date()
): Promise<InfraSeries> {
	const w = windowOf(range, now);
	const bucketSec = RANGES[range].bucketSec;
	let names = entities;
	if (!names.length) names = (await current(tenantId, metric, w, filter)).slice(0, 5).map((r) => r.entity);
	const rows = names.length ? await read(tenantId, buildSeriesQuery(metric, w, bucketSec, names, filter)) : [];
	const points = rows.map((r) => ({ at: Number(r.at), entity: String(r.entity), value: num(r.value) }));
	let app: InfraSeries["app"] = null;
	// The app's own requests: only for one service, or a day at most, so a
	// week of every span is never scanned (otel_traces is sorted by service).
	if (withApp && (filter.service || RANGES[range].ms <= 86_400_000)) {
		const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
		const scope = await traceReadScope(tenantId);
		const q = buildAppHealthQuery(scope.table, w, bucketSec, filter.service || null);
		const { err, data } = await queryScopedTracesSql(q.sql, scope, tenantId, { query_params: q.params, clickhouse_settings: { max_execution_time: QUERY_SECONDS } });
		if (!err && Array.isArray(data)) {
			app = (data as Row[]).map((r) => {
				const requests = num(r.requests) ?? 0;
				const errors = num(r.errors) ?? 0;
				return { at: Number(r.at), requests, errorRate: requests ? errors / requests : 0, p95Ms: num(r.p95Ms) };
			});
		} else if (err && !isMissingTable(err)) {
			app = null;
		}
	}
	return { metric, range, bucketSec, entities: names, points, app };
}
