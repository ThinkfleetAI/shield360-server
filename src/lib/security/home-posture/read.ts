import prisma from "@/lib/prisma";
import { knownAppsQuery } from "@/lib/application-security/read";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { cached } from "@/lib/platform/command-center/cache";
import { dataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { ch } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { listEdgeInstances } from "@/lib/platform/edge/store";
import { edgeRoutedApps } from "@/lib/security/code/exposure";
import { RISK_ALERT_PREFIXES } from "@/lib/security/risk/signals";
import { consoleLog } from "@/utils/log";
import {
	computeCoverage,
	computeRiskExposure,
	connectorHealth,
	countHealth,
	healthOf,
	hostAgentsInService,
	summarizeCves,
	sumKnown,
	utcDay,
	type AlertCounts,
	type CoverageLayerId,
	type CveRiskInput,
	type CveSummary,
	type HealthCounts,
	type HealthKind,
	type HostAgentSeen,
	type SecurityScores,
	type TelemetryHealth,
	type WorkFunnel,
} from "./shared";

// SHIELD: home posture — the reads behind the funnel, the score tiles and
// telemetry health (shared.ts has what each number means). Server functions,
// so the monthly managed report can call them for its own period.
//
// Read budget (performance program: prod ClickHouse is small and busy):
//   Postgres   indexed counts only: the ingest ledger by day, alerts by
//              organization + project + time, response actions and host
//              detections by environment + time, the virtual-patch ledger by
//              day, managed findings by organization + status + time, and the
//              environment's Edge instances, host agents, collectors and
//              connectors (each at most a few hundred rows).
//   ClickHouse three aggregate reads, each GROUP BY with a LIMIT, a row cap
//              and max_execution_time 10: RASP events in the window (the
//              table is pre-counted per minute), and the apps the SDK
//              reported components or guard heartbeats for in the last 7
//              days; plus the apps telemetry knows (a FINAL summary table).
//   Known CVEs one Known CVEs read (as the posture report makes it).
// Nothing reads raw spans. Each answer is kept per environment (5 minutes,
// served stale 10 more while one refresh runs). Alert and finding counts are
// not read for a role outside them; the fleet read is shared per environment
// and what a viewer may see of it is applied after the cache.

const DAY_MS = 86_400_000;
const CACHE_MS = 5 * 60_000;
const STALE_MS = 10 * 60_000;
const SDK_LOOKBACK_DAYS = 7;
const LIMIT = 1000;
const CH_SETTINGS = { readonly: "1", max_execution_time: 10, max_rows_to_read: "50000000", read_overflow_mode: "throw" } as const;

export type PostureEnv = { organisationId: string; projectId: string; databaseConfigId: string };
/** What the caller's role reaches; a part it does not is not read. */
export type PostureAccess = { alerts: boolean; fleet: boolean; connectors: boolean; findings: boolean };
export const FULL_ACCESS: PostureAccess = { alerts: true, fleet: true, connectors: true, findings: true };

type Row = Record<string, unknown>;
const n = (v: unknown) => {
	const x = typeof v === "bigint" ? Number(v) : Number(v);
	return Number.isFinite(x) ? x : 0;
};

async function attempt<T>(name: string, unavailable: string[], read: () => Promise<T>): Promise<T | null> {
	try {
		return await read();
	} catch (err) {
		consoleLog(`Home posture: ${name} unavailable (${err instanceof Error ? err.name : "error"})`);
		unavailable.push(name);
		return null;
	}
}

async function collectorRows(databaseConfigId: string, query: string): Promise<Row[]> {
	if (!query.includes(tenantPredicate(databaseConfigId))) throw new Error("A collector query was about to run without its tenant filter.");
	const { data, err } = await intelligenceDataCollector({ query, clickhouse_settings: CH_SETTINGS }, "query", databaseConfigId);
	if (err) {
		if (isMissingTable(err)) return [];
		throw err instanceof Error ? err : new Error(String(err).slice(0, 200));
	}
	return (Array.isArray(data) ? data : []) as Row[];
}

/** Security alerts of the environment (its own, or its project's when an alert names no environment). */
export const securityAlertWhere = (env: PostureEnv) => ({
	organisationId: env.organisationId,
	AND: [
		{ OR: [{ databaseConfigId: env.databaseConfigId }, { databaseConfigId: null, projectId: env.projectId }] },
		{ OR: RISK_ALERT_PREFIXES.map((p) => ({ kind: { startsWith: p } })) },
	],
});

/** Managed findings about this environment, or the whole organization. */
const findingWhere = (env: PostureEnv) => ({ organisationId: env.organisationId, OR: [{ databaseConfigId: env.databaseConfigId }, { databaseConfigId: null }] });

// ------------------------------------------------------------------ SQL

export function raspTotalsQuery(databaseConfigId: string, start: Date, end: Date): string {
	return `SELECT sum(count) AS events, sumIf(count, decision = 'blocked') AS blocked FROM ${COLLECTOR_TABLES.raspEvents} FINAL
		WHERE ${tenantPredicate(databaseConfigId)} AND occurred_at >= ${ch(start)} AND occurred_at < ${ch(end)} LIMIT 1`;
}

export function sdkLastSeenQueries(databaseConfigId: string, now: Date): { components: string; guards: string } {
	const t = tenantPredicate(databaseConfigId);
	const since = ch(new Date(now.getTime() - SDK_LOOKBACK_DAYS * DAY_MS));
	return {
		components: `SELECT app, toString(max(seen_at)) AS last FROM ${COLLECTOR_TABLES.raspComponents} WHERE ${t} AND seen_at >= ${since} AND app != '' GROUP BY app ORDER BY app LIMIT ${LIMIT}`,
		guards: `SELECT app, toString(max(seen_at)) AS last FROM ${COLLECTOR_TABLES.guardHeartbeats} WHERE ${t} AND seen_at >= ${since} AND app != '' GROUP BY app ORDER BY app LIMIT ${LIMIT}`,
	};
}

/** A ClickHouse time we stored ("2026-10-29 12:00:00.123", UTC) as a Date. */
const chDate = (value: unknown): Date | null => {
	const text = typeof value === "string" ? value : "";
	if (!text) return null;
	const date = new Date(`${text.replace(" ", "T").replace(/(\.\d{3})\d*$/, "$1")}Z`);
	return Number.isNaN(date.getTime()) ? null : date;
};

/** Each app's latest SDK report (components or guard heartbeat) in the last 7 days. */
async function readSdkLastSeen(databaseConfigId: string, now: Date): Promise<Map<string, Date>> {
	const q = sdkLastSeenQueries(databaseConfigId, now);
	const [components, guards] = await Promise.all([collectorRows(databaseConfigId, q.components), collectorRows(databaseConfigId, q.guards)]);
	const out = new Map<string, Date>();
	for (const r of [...components, ...guards]) {
		const app = String(r.app ?? "");
		const at = chDate(r.last);
		if (!app || !at) continue;
		const had = out.get(app);
		if (!had || at > had) out.set(app, at);
	}
	return out;
}

/** How recently a node must have reported its capacity to count as still in its cluster. */
const LIVE_NODE_MS = 15 * 60_000;

/**
 * Each cluster's nodes that reported capacity (the cluster agent's
 * k8s.node.allocatable_cpu) in the last 15 minutes: one aggregate read of a
 * short time range, grouped by cluster, LIMITed.
 */
async function readLiveNodes(databaseConfigId: string, now: Date): Promise<Map<string, Set<string>>> {
	const since = new Date(now.getTime() - LIVE_NODE_MS);
	const query = [
		`SELECT ResourceAttributes['k8s.cluster.name'] AS cluster, groupUniqArray(${LIMIT})(ResourceAttributes['k8s.node.name']) AS nodes`,
		`FROM otel_metrics_gauge`,
		`WHERE MetricName = 'k8s.node.allocatable_cpu' AND TimeUnix >= ${ch(since)} AND TimeUnix <= ${ch(now)}`,
		`  AND ResourceAttributes['k8s.cluster.name'] != '' AND ResourceAttributes['k8s.node.name'] != ''`,
		`GROUP BY cluster`,
		`LIMIT 100`,
	].join("\n");
	const { data, err } = await dataCollector({ query, clickhouse_settings: CH_SETTINGS }, "query", databaseConfigId);
	if (err) {
		if (isMissingTable(err)) return new Map();
		throw err instanceof Error ? err : new Error("Node lists could not be read.");
	}
	const out = new Map<string, Set<string>>();
	for (const r of (Array.isArray(data) ? data : []) as Row[]) {
		const nodes = Array.isArray(r.nodes) ? r.nodes.map(String).filter(Boolean) : [];
		if (r.cluster && nodes.length) out.set(String(r.cluster), new Set(nodes));
	}
	return out;
}

async function readKnownApps(databaseConfigId: string): Promise<string[]> {
	const { data, err } = await intelligenceDataCollector({ query: knownAppsQuery(), clickhouse_settings: CH_SETTINGS }, "query", databaseConfigId);
	if (err) {
		if (isMissingTable(err)) return [];
		throw err instanceof Error ? err : new Error("Apps could not be read.");
	}
	return ((Array.isArray(data) ? data : []) as Row[]).map((r) => String(r.app ?? "")).filter(Boolean);
}

// ------------------------------------------------------------------ funnel

/** The "work done for you" funnel over one window (Home's range, or a report's period). */
export async function readWorkFunnel(env: PostureEnv, window: { start: Date; end: Date }, access: PostureAccess = FULL_ACCESS): Promise<WorkFunnel> {
	const key = `home-posture:${env.databaseConfigId}:funnel:${window.start.getTime()}:${window.end.getTime()}:${Number(access.alerts)}${Number(access.findings)}`;
	return cached(key, CACHE_MS, () => computeFunnel(env, window, access));
}

/** Home's window: the range ending now, its end rounded down to the cache period so repeat views share one read. */
export function homeWindow(rangeMs: number, now: Date): { start: Date; end: Date } {
	const end = new Date(Math.floor(now.getTime() / CACHE_MS) * CACHE_MS);
	return { start: new Date(end.getTime() - rangeMs), end };
}

async function computeFunnel(env: PostureEnv, window: { start: Date; end: Date }, access: PostureAccess): Promise<WorkFunnel> {
	const { start, end } = window;
	const unavailable: string[] = [];
	const restricted: string[] = [];
	const range = { gte: start, lt: end };
	const days = { gte: utcDay(start), lte: utcDay(end) };
	const dbc = env.databaseConfigId;

	const [observed, rasp, host, responses, vpBlocked] = await Promise.all([
		attempt("observed", unavailable, async () => n((await prisma.ingestUsageDay.aggregate({ where: { databaseConfigId: dbc, day: days }, _sum: { received: true } }))._sum.received)),
		attempt("rasp", unavailable, async () => {
			const row = (await collectorRows(dbc, raspTotalsQuery(dbc, start, end)))[0] ?? {};
			return { events: n(row.events), blocked: n(row.blocked) };
		}),
		attempt("host", unavailable, () => prisma.hostDetection.count({ where: { databaseConfigId: dbc, at: range } })),
		attempt("responses", unavailable, async () => {
			const groups = await prisma.responseAction.groupBy({ by: ["outcome"], where: { databaseConfigId: dbc, createdAt: range }, _count: { _all: true } });
			const of = (o: string) => groups.find((g) => g.outcome === o)?._count._all ?? 0;
			const total = groups.filter((g) => g.outcome !== "skipped").reduce((s, g) => s + g._count._all, 0);
			return { total, prevented: of("blocked") + of("challenged") };
		}),
		attempt("virtual_patches", unavailable, async () => n((await prisma.virtualPatchProtectionStat.aggregate({ where: { databaseConfigId: dbc, day: days }, _sum: { blocked: true } }))._sum.blocked)),
	]);

	let detections: number | null = null;
	let triaged: number | null = null;
	let escalatedAlerts: number | null = null;
	if (access.alerts) {
		const raised = { ...securityAlertWhere(env), firedAt: range };
		const counts = await attempt("alerts", unavailable, () =>
			Promise.all([
				prisma.alertEvent.count({ where: raised }),
				prisma.alertEvent.count({ where: { ...raised, OR: [{ acknowledgedAt: { not: null } }, { status: "resolved" }, { analystFindingId: { not: null } }] } }),
				prisma.alertEvent.count({ where: { ...raised, status: "firing", acknowledgedAt: null, severity: { in: ["warning", "critical"] } } }),
			])
		);
		if (counts) [detections, triaged, escalatedAlerts] = counts;
	} else restricted.push("alerts");

	let findings: number | null = null;
	if (access.findings) {
		findings = await attempt("findings", unavailable, () => prisma.managedFinding.count({ where: { ...findingWhere(env), createdAt: range, status: { in: ["open", "acknowledged"] } } }));
	} else restricted.push("findings");

	const eventsTotal = sumKnown([rasp?.events, host, responses?.total]);
	return {
		start: start.toISOString(),
		end: end.toISOString(),
		observed,
		events: eventsTotal === null ? null : { total: eventsTotal, rasp: rasp?.events ?? null, host, edge: responses?.total ?? null },
		detections,
		triaged,
		escalated: escalatedAlerts === null ? null : { total: escalatedAlerts + (findings ?? 0), alerts: escalatedAlerts, findings },
		prevented: { edge: responses?.prevented ?? null, sdk: rasp?.blocked ?? null, virtualPatches: vpBlocked },
		unavailable,
		restricted,
	};
}

// ------------------------------------------------------------------ scores

/** The apps telemetry knows, those behind Edge and those whose SDK reported, plus host agents and connectors. Kept per environment. */
type FleetRead = {
	apps: string[] | null;
	edgeApps: Set<string> | null;
	sdk: Map<string, Date> | null;
	hostAgents: HostAgentSeen[] | null;
	connectors: { status: string }[] | null;
	unavailable: string[];
};

async function readFleet(env: PostureEnv, now: Date): Promise<FleetRead> {
	return cached(
		`home-posture:${env.databaseConfigId}:fleet`,
		CACHE_MS,
		async () => {
			const unavailable: string[] = [];
			const dbc = env.databaseConfigId;
			const [apps, edgeApps, sdk, hostAgents, connectors] = await Promise.all([
				attempt("apps", unavailable, () => readKnownApps(dbc)),
				attempt("edge", unavailable, () => edgeRoutedApps(dbc, now)),
				attempt("sdk", unavailable, () => readSdkLastSeen(dbc, now)),
				attempt("host", unavailable, async () => {
					const agents = await prisma.hostAgent.findMany({ where: { databaseConfigId: dbc }, select: { lastHeartbeatAt: true, sensor: true, node: true, cluster: true }, take: LIMIT });
					const live = agents.some((a) => a.node && a.cluster) ? await readLiveNodes(dbc, now).catch(() => null) : null;
					return hostAgentsInService(agents, live, now);
				}),
				attempt("connectors", unavailable, async () => {
					const config = await prisma.databaseConfig.findUnique({ where: { id: dbc }, select: { environment: true } });
					return prisma.connectorInstance.findMany({
						where: { organisationId: env.organisationId, projectId: env.projectId, environment: config?.environment || "production", category: { not: "datasource" } },
						select: { status: true },
						take: LIMIT,
					});
				}),
			]);
			return { apps, edgeApps, sdk, hostAgents, connectors, unavailable };
		},
		now.getTime(),
		STALE_MS
	);
}

type CveRead = { summary: CveSummary } | { summary: null };

async function readOpenCves(env: PostureEnv, now: Date): Promise<CveRead> {
	return cached(
		`home-posture:${env.databaseConfigId}:cves`,
		CACHE_MS,
		async () => {
			const { readExposures, componentsUnavailable } = await import("@/lib/security/patch-feed/exposure-read");
			const list = await readExposures(env.databaseConfigId, now);
			if (componentsUnavailable(list.unavailable)) return { summary: null };
			const open: CveRiskInput[] = list.exposures
				.filter((e) => !e.resolved)
				.map((e) => ({ severity: String(e.severity || "unknown"), kev: !!e.kev, epss: e.epss?.score ?? null, reach: e.reach ?? null, coverage: e.coverage }));
			return { summary: summarizeCves(open) };
		},
		now.getTime(),
		STALE_MS
	);
}

export async function readOpenSecurityAlerts(env: PostureEnv): Promise<AlertCounts> {
	const firing = { ...securityAlertWhere(env), status: "firing" };
	const groups = await prisma.alertEvent.groupBy({ by: ["severity"], where: firing, _count: { _all: true } });
	const of = (s: string) => groups.find((g) => g.severity === s)?._count._all ?? 0;
	const acknowledged = await prisma.alertEvent.count({ where: { ...firing, acknowledgedAt: { not: null } } });
	return { critical: of("critical"), warning: of("warning"), info: of("info"), acknowledged };
}

/** Coverage, risk exposure and open security alerts, as of now. */
export async function readSecurityScores(env: PostureEnv, access: PostureAccess = FULL_ACCESS, now = new Date()): Promise<SecurityScores> {
	const unavailable: string[] = [];
	const restricted: string[] = [];
	const [fleet, cves, openAlerts] = await Promise.all([
		readFleet(env, now),
		attempt("cves", unavailable, () => readOpenCves(env, now)),
		access.alerts ? attempt("alerts", unavailable, () => readOpenSecurityAlerts(env)) : Promise.resolve(null),
	]);
	if (!access.alerts) restricted.push("alerts");
	if (!access.fleet) restricted.push("fleet");
	if (!access.connectors) restricted.push("connectors");
	unavailable.push(...fleet.unavailable);
	if (cves && cves.summary === null) unavailable.push("cves");

	const fresh = (at: Date | null) => !!at && now.getTime() - at.getTime() <= DAY_MS;
	const sdkApps = fleet.sdk ? new Set(Array.from(fleet.sdk.entries()).filter(([, at]) => fresh(at)).map(([app]) => app)) : null;
	const restrictedLayers: Partial<Record<CoverageLayerId, boolean>> = { edge: !access.fleet, host: !access.fleet, connectors: !access.connectors };
	const coverage = computeCoverage({
		apps: fleet.apps,
		edgeApps: fleet.edgeApps,
		sdkApps,
		hostAgents: fleet.hostAgents ? { enrolled: fleet.hostAgents.length, reporting: fleet.hostAgents.filter((h) => healthOf("host", h.lastHeartbeatAt, now) === "healthy").length } : null,
		connectors: fleet.connectors ? { configured: fleet.connectors.length, active: fleet.connectors.filter((c) => connectorHealth(c.status) === "healthy").length } : null,
		restricted: restrictedLayers,
	});
	const risk = computeRiskExposure({ cves: cves?.summary ?? null, alerts: openAlerts, coverage: coverage.score });
	return { generatedAt: now.toISOString(), coverage, risk, openAlerts, unavailable: Array.from(new Set(unavailable)), restricted };
}

// ------------------------------------------------------------------ telemetry health

export async function readTelemetryHealth(env: PostureEnv, access: PostureAccess = FULL_ACCESS, now = new Date()): Promise<TelemetryHealth> {
	const unavailable: string[] = [];
	const restricted: string[] = [];
	const kinds: Record<HealthKind, HealthCounts | null> = { sdk: null, edge: null, host: null, collectors: null, connectors: null };
	const fleet = await readFleet(env, now);
	if (fleet.sdk) kinds.sdk = countHealth(Array.from(fleet.sdk.values()).map((at) => healthOf("sdk", at, now)));
	else unavailable.push("sdk");
	if (access.fleet) {
		if (fleet.hostAgents) kinds.host = countHealth(fleet.hostAgents.map((h) => healthOf("host", h.lastHeartbeatAt, now, h.sensor === "none")));
		else unavailable.push("host");
		const dbc = env.databaseConfigId;
		const [edge, devices] = await Promise.all([
			attempt("edge", unavailable, () =>
				cached(`home-posture:${dbc}:edge-instances`, CACHE_MS, () => listEdgeInstances(dbc), now.getTime(), STALE_MS)
			),
			attempt("collectors", unavailable, () =>
				prisma.collectorDevice.findMany({ where: { databaseConfigId: dbc, revokedAt: null, kind: { not: "edge" } }, select: { lastSeenAt: true }, take: 5000 })
			),
		]);
		if (edge) kinds.edge = countHealth(edge.filter((i) => i.status !== "revoked").map((i) => healthOf("edge", i.lastSeenAt, now, i.health === "degraded")));
		if (devices) kinds.collectors = countHealth(devices.map((d) => healthOf("collectors", d.lastSeenAt, now)));
	} else restricted.push("fleet");
	if (access.connectors) {
		if (fleet.connectors) kinds.connectors = countHealth(fleet.connectors.map((c) => connectorHealth(c.status)));
		else unavailable.push("connectors");
	} else restricted.push("connectors");
	return { generatedAt: now.toISOString(), kinds, unavailable: Array.from(new Set(unavailable)), restricted };
}
